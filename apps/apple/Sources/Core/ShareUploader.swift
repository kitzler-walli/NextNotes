import Foundation

/// Content shared into NextNotes from another app (share extension).
struct SharedContent: Codable {
    struct File: Codable {
        let filename: String
        let mimeType: String
        /// Relative to the item's inbox folder once stored there.
        var path: String
    }
    var text: String
    var url: String
    var notebookPath: String
    var files: [File]
}

/// Sends shared content to the server as a new note in one request
/// (POST /apps/nextnotes/api/v1/notes/import - the server builds the note).
struct ShareUploader {
    let account: Account
    var session: URLSession = .shared

    func upload(_ content: SharedContent, fileData: (SharedContent.File) throws -> Data) async throws {
        let boundary = "NextNotes-\(UUID().uuidString)"
        var body = Data()
        func field(_ name: String, _ value: String) {
            body.append("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n")
        }
        field("path", content.notebookPath)
        field("text", content.text)
        field("url", content.url)
        for (index, file) in content.files.enumerated() {
            let safeName = file.filename.replacingOccurrences(of: "\"", with: "'")
            body.append("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\(index)\"; filename=\"\(safeName)\"\r\nContent-Type: \(file.mimeType)\r\n\r\n")
            body.append(try fileData(file))
            body.append("\r\n")
        }
        body.append("--\(boundary)--\r\n")

        var request = URLRequest(url: URL(string: account.server.absoluteString.trimmingSuffix("/") + "/ocs/v2.php/apps/nextnotes/api/v1/notes/import?format=json")!)
        request.httpMethod = "POST"
        request.setValue(account.basicAuthorization, forHTTPHeaderField: "Authorization")
        request.setValue("true", forHTTPHeaderField: "OCS-APIRequest")
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        let (_, response) = try await session.upload(for: request, from: body)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 201 || status == 200 else {
            throw URLError(status == 401 ? .userAuthenticationRequired : .badServerResponse)
        }
    }
}

/// Shares that couldn't be sent right away (offline): kept in the app
/// group container and sent by the app later (see AppModel).
enum SharedInbox {
    static var directory: URL? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "NNAppGroup") as? String, !group.isEmpty,
              let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else {
            return nil
        }
        let inbox = container.appendingPathComponent("Inbox", isDirectory: true)
        try? FileManager.default.createDirectory(at: inbox, withIntermediateDirectories: true)
        return inbox
    }

    /// Stores a share; `files` are the raw bytes for `content.files`.
    static func store(_ content: SharedContent, files: [Data]) throws {
        guard let directory else { throw CocoaError(.fileNoSuchFile) }
        let item = directory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: item, withIntermediateDirectories: true)
        var stored = content
        for (index, data) in files.enumerated() {
            let name = "file\(index)"
            try data.write(to: item.appendingPathComponent(name))
            stored.files[index].path = name
        }
        try JSONEncoder().encode(stored).write(to: item.appendingPathComponent("share.json"))
    }

    static let notificationName = "at.kw.nextnotes.inbox"

    /// Tells a running NextNotes app that a share is waiting.
    static func notifyApp() {
        CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(notificationName as CFString), nil, nil, true)
    }

    /// Calls `handler` whenever a share extension stores something.
    static func observe(_ handler: @escaping () -> Void) {
        observer = handler
        CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(), nil, { _, _, _, _, _ in
            DispatchQueue.main.async { SharedInbox.observer?() }
        }, notificationName as CFString, nil, .deliverImmediately)
    }

    private static var observer: (() -> Void)?

    /// Sends every waiting share; stops at the first failure (still offline).
    @discardableResult
    static func flush(account: Account) async -> Int {
        var sent = 0
        guard let directory, let items = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) else { return 0 }
        for item in items.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
            guard let data = try? Data(contentsOf: item.appendingPathComponent("share.json")),
                  let content = try? JSONDecoder().decode(SharedContent.self, from: data) else {
                try? FileManager.default.removeItem(at: item)
                continue
            }
            do {
                try await ShareUploader(account: account).upload(content) { file in
                    try Data(contentsOf: item.appendingPathComponent(file.path))
                }
                try? FileManager.default.removeItem(at: item)
                sent += 1
            } catch {
                return sent
            }
        }
        return sent
    }
}

extension Data {
    mutating func append(_ string: String) {
        append(Data(string.utf8))
    }
}

extension String {
    func trimmingSuffix(_ suffix: String) -> String {
        hasSuffix(suffix) ? String(dropLast(suffix.count)) : self
    }
}
