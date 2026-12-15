import CryptoKit
import Foundation
import UniformTypeIdentifiers
import WebKit

/// Serves the web UI at `nextnotes-app://app/…`:
/// - files bundled with the app (index.html, the JS bundle) come from
///   `Resources/web`;
/// - every other path - the OCS API, and the root-relative image/attachment
///   URLs stored inside notes - is proxied to the Nextcloud server with the
///   account's app password. The page never talks to the server directly
///   (no CORS, no cookies), and existing notes' asset URLs keep working.
///
/// Note assets (immutable ids) are also kept on disk so notes show their
/// images offline; see `AssetDiskCache`.
final class AppSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "nextnotes-app"
    static let startURL = URL(string: "\(scheme)://app/index.html")!

    private let webRoot: URL
    private let account: Account
    private let session: URLSession
    private let cache: AssetDiskCache
    /// Demo mode: answers what would otherwise go to the server.
    private let demo: DemoBackend?
    private var tasks: [ObjectIdentifier: URLSessionTask] = [:]
    private let lock = NSLock()

    init(account: Account, demo: DemoBackend? = nil, webRoot: URL = Bundle.main.url(forResource: "web", withExtension: nil)!, cache: AssetDiskCache = .shared) {
        self.account = account
        self.demo = demo
        self.webRoot = webRoot
        self.cache = cache
        let configuration = URLSessionConfiguration.default
        // Authentication is the app password on every request - no cookies,
        // so there's never a stale Nextcloud browser session in play.
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        self.session = URLSession(configuration: configuration)
    }

    enum Route: Equatable {
        case bundled(String)
        case proxied(URL)
    }

    /// Where a request for `url` is answered from.
    static func route(for url: URL, server: URL, bundledFiles: Set<String>) -> Route? {
        guard url.scheme == scheme, url.host == "app" else { return nil }
        let path = url.path.isEmpty || url.path == "/" ? "/index.html" : url.path
        let name = String(path.dropFirst())
        if bundledFiles.contains(name) {
            return .bundled(name)
        }
        var components = URLComponents(url: server, resolvingAgainstBaseURL: false)!
        components.path = server.path.trimmingSuffix("/") + path
        components.percentEncodedQuery = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedQuery
        return components.url.map(Route.proxied)
    }

    /// Note assets are immutable (a new upload gets a new id), so a cached
    /// copy is always correct.
    static func isCacheableAsset(_ path: String) -> Bool {
        path.range(of: #"/apps/nextnotes/api/v1/notes/\d+/assets/(asset|shapes|attachment)/"#, options: .regularExpression) != nil
    }

    private lazy var bundledFiles: Set<String> = {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: webRoot.path)) ?? []
        return Set(names)
    }()

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url,
              let route = Self.route(for: url, server: account.server, bundledFiles: bundledFiles) else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        switch route {
        case .bundled(let name):
            serveBundled(name, url: url, task: urlSchemeTask)
        case .proxied(let target):
            if let demo {
                let request = urlSchemeTask.request
                let answer = demo.respond(method: request.httpMethod ?? "GET", path: url.path, query: url.query(percentEncoded: true),
                                          contentType: request.value(forHTTPHeaderField: "Content-Type"), body: Self.body(of: request))
                respond(urlSchemeTask, url: url, status: answer.status, headers: answer.headers, body: answer.body)
                return
            }
            proxy(urlSchemeTask, to: target)
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        lock.lock()
        let task = tasks.removeValue(forKey: ObjectIdentifier(urlSchemeTask))
        lock.unlock()
        task?.cancel()
    }

    private func serveBundled(_ name: String, url: URL, task: WKURLSchemeTask) {
        guard let data = try? Data(contentsOf: webRoot.appendingPathComponent(name)) else {
            respond(task, url: url, status: 404, headers: [:], body: Data())
            return
        }
        let mime = UTType(filenameExtension: (name as NSString).pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        respond(task, url: url, status: 200, headers: ["Content-Type": mime, "Cache-Control": "no-cache"], body: data)
    }

    private func proxy(_ schemeTask: WKURLSchemeTask, to target: URL) {
        let original = schemeTask.request
        let pageURL = original.url!
        var request = URLRequest(url: target)
        request.httpMethod = original.httpMethod ?? "GET"
        request.httpBody = Self.body(of: original)
        for (field, value) in original.allHTTPHeaderFields ?? [:] where !["host", "origin", "cookie", "referer"].contains(field.lowercased()) {
            request.setValue(value, forHTTPHeaderField: field)
        }
        request.setValue(account.basicAuthorization, forHTTPHeaderField: "Authorization")
        if target.path.hasPrefix(account.server.path.trimmingSuffix("/") + "/ocs/") {
            request.setValue("true", forHTTPHeaderField: "OCS-APIRequest")
        }

        let isGet = request.httpMethod == "GET"
        let cacheable = isGet && Self.isCacheableAsset(target.path)
        if cacheable, let cached = cache.load(for: target) {
            respond(schemeTask, url: pageURL, status: 200, headers: cached.headers, body: cached.body)
            return
        }

        let dataTask = session.dataTask(with: request) { [weak self] data, response, error in
            guard let self, self.finish(schemeTask) else { return }
            if let http = response as? HTTPURLResponse, let data {
                var headers: [String: String] = [:]
                for (key, value) in http.allHeaderFields {
                    guard let key = key as? String, let value = value as? String else { continue }
                    // URLSession already decoded the body; passing these on
                    // would make WebKit decode (or length-check) it again.
                    if ["content-encoding", "content-length", "transfer-encoding", "set-cookie"].contains(key.lowercased()) { continue }
                    headers[key] = value
                }
                if cacheable, http.statusCode == 200 {
                    self.cache.store(data, headers: headers, for: target)
                }
                self.respond(schemeTask, url: pageURL, status: http.statusCode, headers: headers, body: data)
            } else if isGet, let cached = self.cache.load(for: target) {
                // Offline: whatever this device saw before.
                self.respond(schemeTask, url: pageURL, status: 200, headers: cached.headers, body: cached.body)
            } else {
                DispatchQueue.main.async {
                    schemeTask.didFailWithError(error ?? URLError(.notConnectedToInternet))
                }
            }
        }
        lock.lock()
        tasks[ObjectIdentifier(schemeTask)] = dataTask
        lock.unlock()
        dataTask.resume()
    }

    /// Removes the task from the in-flight set; false if WebKit already
    /// stopped it (answering a stopped task raises an exception).
    private func finish(_ schemeTask: WKURLSchemeTask) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return tasks.removeValue(forKey: ObjectIdentifier(schemeTask)) != nil
    }

    private func respond(_ task: WKURLSchemeTask, url: URL, status: Int, headers: [String: String], body: Data) {
        DispatchQueue.main.async {
            let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
            task.didReceive(response)
            task.didReceive(body)
            task.didFinish()
        }
    }

    /// WebKit hands over a fetch()/XHR body either as data or as a stream.
    ///
    /// Not every body arrives at all: one that contains a Blob or File
    /// (`FormData` with a file, a `Blob` sent directly) is resolved in the
    /// network process, which a scheme handler bypasses, so it reaches us
    /// as neither data nor stream - see `SchemeHandlerBodyTests`. The web
    /// UI therefore builds its uploads' multipart bytes itself when it
    /// runs natively (web/src/api/assetsApi.ts buildMultipartUpload()); a
    /// plain ArrayBuffer body does come through.
    static func body(of request: URLRequest) -> Data? {
        if let body = request.httpBody {
            return body
        }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: 64 * 1024)
        defer { buffer.deallocate() }
        while stream.hasBytesAvailable {
            let read = stream.read(buffer, maxLength: 64 * 1024)
            if read <= 0 { break }
            data.append(buffer, count: read)
        }
        return data
    }
}

/// Disk cache for note assets (images, attachments, drawings), so notes
/// show them offline. Keyed by the asset's server URL.
final class AssetDiskCache {
    static let shared = AssetDiskCache()

    struct Entry: Codable {
        let headers: [String: String]
        let body: Data
    }

    private let directory: URL

    init(directory: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("NextNotesAssets", isDirectory: true)) {
        self.directory = directory
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    private func file(for url: URL) -> URL {
        let digest = SHA256.hash(data: Data(url.absoluteString.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent(digest)
    }

    func load(for url: URL) -> Entry? {
        guard let data = try? Data(contentsOf: file(for: url)) else { return nil }
        return try? PropertyListDecoder().decode(Entry.self, from: data)
    }

    func store(_ body: Data, headers: [String: String], for url: URL) {
        guard let data = try? PropertyListEncoder().encode(Entry(headers: headers, body: body)) else { return }
        try? data.write(to: file(for: url), options: .atomic)
    }

    func removeAll() {
        try? FileManager.default.removeItem(at: directory)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }
}
