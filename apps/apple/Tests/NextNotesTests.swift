import WebKit
import XCTest
@testable import NextNotes

final class LoginFlowTests: XCTestCase {
    func testServerAddressNormalization() {
        XCTAssertEqual(LoginFlowV2.normalizeServer("cloud.example.com")?.absoluteString, "https://cloud.example.com")
        XCTAssertEqual(LoginFlowV2.normalizeServer(" https://cloud.example.com/ ")?.absoluteString, "https://cloud.example.com")
        XCTAssertEqual(LoginFlowV2.normalizeServer("https://example.com/nextcloud/index.php")?.absoluteString, "https://example.com/nextcloud")
        XCTAssertEqual(LoginFlowV2.normalizeServer("http://localhost:8180")?.absoluteString, "http://localhost:8180")
        XCTAssertNil(LoginFlowV2.normalizeServer(""))
        XCTAssertNil(LoginFlowV2.normalizeServer("ftp://example.com"))
    }

    func testDecodesLoginFlowResponses() throws {
        let start = try JSONDecoder().decode(LoginFlowV2.Start.self, from: Data("""
        {"poll":{"token":"abc","endpoint":"https://cloud.example.com/login/v2/poll"},"login":"https://cloud.example.com/login/v2/flow/xyz"}
        """.utf8))
        XCTAssertEqual(start.poll.token, "abc")
        XCTAssertEqual(start.login.absoluteString, "https://cloud.example.com/login/v2/flow/xyz")

        let credentials = try JSONDecoder().decode(LoginFlowV2.Credentials.self, from: Data("""
        {"server":"https://cloud.example.com","loginName":"alice","appPassword":"secret"}
        """.utf8))
        XCTAssertEqual(credentials.loginName, "alice")
        XCTAssertEqual(Account(server: credentials.server, loginName: "alice", appPassword: "secret").basicAuthorization, "Basic YWxpY2U6c2VjcmV0")
    }
}

final class SchemeHandlerTests: XCTestCase {
    private let server = URL(string: "https://cloud.example.com/nextcloud")!
    private let bundled: Set<String> = ["index.html", "nextnotes-native.js"]

    func testBundledFilesAreServedLocally() {
        XCTAssertEqual(AppSchemeHandler.route(for: URL(string: "nextnotes-app://app/index.html")!, server: server, bundledFiles: bundled), .bundled("index.html"))
        XCTAssertEqual(AppSchemeHandler.route(for: URL(string: "nextnotes-app://app/")!, server: server, bundledFiles: bundled), .bundled("index.html"))
        XCTAssertEqual(AppSchemeHandler.route(for: URL(string: "nextnotes-app://app/nextnotes-native.js")!, server: server, bundledFiles: bundled), .bundled("nextnotes-native.js"))
    }

    func testEverythingElseIsProxiedToTheServer() {
        let api = URL(string: "nextnotes-app://app/ocs/v2.php/apps/nextnotes/api/v1/notes?format=json")!
        XCTAssertEqual(AppSchemeHandler.route(for: api, server: server, bundledFiles: bundled), .proxied(URL(string: "https://cloud.example.com/nextcloud/ocs/v2.php/apps/nextnotes/api/v1/notes?format=json")!))
        XCTAssertNil(AppSchemeHandler.route(for: URL(string: "https://evil.example.com/x")!, server: server, bundledFiles: bundled))
    }

    func testOnlyNoteAssetsAreCached() {
        XCTAssertTrue(AppSchemeHandler.isCacheableAsset("/ocs/v2.php/apps/nextnotes/api/v1/notes/12/assets/asset/abc.png"))
        XCTAssertTrue(AppSchemeHandler.isCacheableAsset("/nextcloud/ocs/v2.php/apps/nextnotes/api/v1/notes/12/assets/shapes/def"))
        XCTAssertFalse(AppSchemeHandler.isCacheableAsset("/ocs/v2.php/apps/nextnotes/api/v1/notes"))
        XCTAssertFalse(AppSchemeHandler.isCacheableAsset("/ocs/v2.php/apps/nextnotes/api/v1/notes/12/state"))
    }

    func testRequestBodyFromStream() {
        var request = URLRequest(url: URL(string: "nextnotes-app://app/x")!)
        request.httpBodyStream = InputStream(data: Data("form=body".utf8))
        XCTAssertEqual(AppSchemeHandler.body(of: request), Data("form=body".utf8))
    }
}

/// Why the web UI assembles its uploads' multipart bytes itself when it
/// runs in the app (web/src/api/assetsApi.ts buildMultipartUpload()):
/// WebKit never hands a scheme handler a request body that contains a
/// Blob or File, so a plain `FormData` upload arrived here with no body
/// and the server answered "no file uploaded". If this test ever starts
/// failing because a blob body *does* come through, that workaround can go.
final class SchemeHandlerBodyTests: XCTestCase {
    /// Answers every request with what `AppSchemeHandler.body(of:)` made
    /// of its body, so the page can read it back.
    private final class BodyEcho: NSObject, WKURLSchemeHandler {
        func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
            let url = task.request.url!
            let body: Data
            if url.path == "/index.html" {
                body = Data("<!doctype html><title>t</title>".utf8)
            } else {
                body = Data(String(AppSchemeHandler.body(of: task.request)?.count ?? -1).utf8)
            }
            task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/plain"])!)
            task.didReceive(body)
            task.didFinish()
        }

        func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
    }

    /// The byte count the handler saw, as text ("-1" for no body at all).
    private func forwardedBytes(from webView: WKWebView, postingBody js: String) throws -> String {
        // callAsyncJavaScript runs this as an async function body.
        let script = """
        const res = await fetch('\(AppSchemeHandler.scheme)://app/upload', { method: 'POST', body: \(js) });
        return await res.text();
        """
        var result: String?
        var failure: Error?
        let done = expectation(description: "fetch finished")
        webView.callAsyncJavaScript(script, in: nil, in: .page) { outcome in
            switch outcome {
            case .success(let value): result = value as? String
            case .failure(let error): failure = error
            }
            done.fulfill()
        }
        wait(for: [done], timeout: 20)
        if let failure { throw failure }
        return try XCTUnwrap(result)
    }

    @MainActor
    func testABlobBackedBodyNeverReachesTheHandlerButAnArrayBufferDoes() throws {
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(BodyEcho(), forURLScheme: AppSchemeHandler.scheme)
        let webView = WKWebView(frame: .zero, configuration: configuration)
        let loaded = expectation(description: "page loaded")
        let delegate = LoadWaiter(loaded)
        webView.navigationDelegate = delegate
        webView.load(URLRequest(url: AppSchemeHandler.startURL))
        wait(for: [loaded], timeout: 20)

        // A string body (every other API call in the app) arrives.
        XCTAssertEqual(try forwardedBytes(from: webView, postingBody: "new URLSearchParams({ a: 'b' })"), "3")
        // FormData carrying a file - what a pasted image used to be - does not.
        XCTAssertEqual(
            try forwardedBytes(from: webView, postingBody: """
            (() => { const f = new FormData(); f.append('file', new Blob([new Uint8Array(4096)], { type: 'image/png' }), 'x.png'); return f; })()
            """),
            "-1",
        )
        // The multipart bytes the web UI builds itself do.
        XCTAssertEqual(try forwardedBytes(from: webView, postingBody: "new Uint8Array(4096).buffer"), "4096")
    }

    private final class LoadWaiter: NSObject, WKNavigationDelegate {
        private let loaded: XCTestExpectation
        init(_ loaded: XCTestExpectation) { self.loaded = loaded }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded.fulfill() }
    }
}

final class AttachmentOpenerTests: XCTestCase {
    func testFileNameOfAnAttachmentURLDropsTheStoragePrefix() {
        let url = URL(string: "nextnotes-app://app/ocs/v2.php/apps/nextnotes/api/v1/notes/5021/assets/attachment/8a5f8fbf-Pr%C3%A4sentation%202026.pptx")!
        XCTAssertEqual(AttachmentOpener.filename(for: url), "Präsentation 2026.pptx")
    }

    func testFileNameWithoutAStoragePrefixIsKept() {
        let url = URL(string: "nextnotes-app://app/ocs/v2.php/apps/nextnotes/api/v1/notes/1/assets/asset/0123456789abcdef.png")!
        XCTAssertEqual(AttachmentOpener.filename(for: url), "0123456789abcdef.png")
    }
}

final class AccountStoreTests: XCTestCase {
    func testKeychainRoundTrip() throws {
        let store = AccountStore(service: "at.kw.nextnotes.tests", key: UUID().uuidString)
        let account = Account(server: URL(string: "https://cloud.example.com")!, loginName: "alice", appPassword: "secret")
        guard store.save(account) else {
            throw XCTSkip("Keychain not available to an ad-hoc signed test host")
        }
        XCTAssertEqual(store.load(), account)
        store.delete()
        XCTAssertNil(store.load())
    }
}

final class NotebookTreeTests: XCTestCase {
    func testTreeIsDepthFirstWithRootFirstAndSortedSiblings() {
        let notebooks = [
            ServerAPI.Notebook(name: "Work", path: "/Notes/Work", parent: "/Notes"),
            ServerAPI.Notebook(name: "Clients", path: "/Notes/Work/Clients", parent: "/Notes/Work"),
            ServerAPI.Notebook(name: "Notes", path: "/Notes", parent: nil),
            ServerAPI.Notebook(name: "Archive", path: "/Notes/Archive", parent: "/Notes"),
            ServerAPI.Notebook(name: "ACME", path: "/Notes/Work/Clients/ACME", parent: "/Notes/Work/Clients"),
            // Parent unknown: shown at the top level instead of hidden.
            ServerAPI.Notebook(name: "Stray", path: "/Elsewhere/Stray", parent: "/Elsewhere"),
        ]
        let rows = ServerAPI.Notebook.tree(notebooks).map { "\($0.depth):\($0.notebook.name)" }
        XCTAssertEqual(rows, ["0:Notes", "0:Archive", "0:Stray", "0:Work", "1:Clients", "2:ACME"])
    }
}

final class DemoBackendTests: XCTestCase {
    private let api = "/ocs/v2.php/apps/nextnotes/api/v1"

    private func data(_ response: DemoBackend.Response) throws -> Any {
        let envelope = try XCTUnwrap(JSONSerialization.jsonObject(with: response.body) as? [String: Any])
        return try XCTUnwrap((envelope["ocs"] as? [String: Any])?["data"])
    }

    private func form(_ fields: [String: String]) -> Data {
        var components = URLComponents()
        components.queryItems = fields.map { URLQueryItem(name: $0.key, value: $0.value) }
        // Like URLSearchParams in the page: a literal "+" is escaped.
        return Data((components.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B").utf8)
    }

    private func send(_ backend: DemoBackend, _ method: String, _ path: String, _ fields: [String: String] = [:], query: String? = nil) -> DemoBackend.Response {
        backend.respond(method: method, path: api + path, query: query, contentType: "application/x-www-form-urlencoded", body: fields.isEmpty ? nil : form(fields))
    }

    func testTheBundledLibrariesLoadInBothLanguages() throws {
        for language in ["en", "de-AT"] {
            let backend = DemoBackend(language: language)
            let notes = try XCTUnwrap(data(send(backend, "GET", "/notes")) as? [[String: Any]])
            XCTAssertEqual(notes.count, 8, language)
            let notebooks = try XCTUnwrap(data(send(backend, "GET", "/notebooks")) as? [[String: Any]])
            XCTAssertEqual(notebooks.first?["path"] as? String, "/Notes")
            XCTAssertEqual(notebooks.count, 7, language)
            // Every note opens: a document, and the Yjs state the editor loads.
            for note in notes {
                let id = try XCTUnwrap(note["fileId"] as? Int)
                let state = try XCTUnwrap(data(send(backend, "GET", "/notes/\(id)/state")) as? [String: Any])
                XCTAssertFalse((state["crdtBase64"] as? String ?? "").isEmpty)
                XCTAssertTrue(notebooks.contains { $0["path"] as? String == note["folder"] as? String })
            }
        }
        let german = try XCTUnwrap(data(send(DemoBackend(language: "de"), "GET", "/notes")) as? [[String: Any]])
        XCTAssertTrue(german.contains { $0["title"] as? String == "Willkommen bei NextNotes" })
    }

    func testEveryAssetADemoNoteRefersToIsServed() throws {
        let backend = DemoBackend(language: "en")
        let notes = try XCTUnwrap(data(send(backend, "GET", "/notes")) as? [[String: Any]])
        var found = 0
        for note in notes {
            let id = try XCTUnwrap(note["fileId"] as? Int)
            let detail = send(backend, "GET", "/notes/\(id)")
            let json = String(decoding: detail.body, as: UTF8.self).replacingOccurrences(of: "\\/", with: "/")
            for match in json.matches(of: #/(/ocs/v2\.php/apps/nextnotes/api/v1/notes/\d+/assets/[a-z]+/[^"]+)"/#) {
                let path = String(match.1).removingPercentEncoding ?? String(match.1)
                XCTAssertNotNil(backend.assetData(path: path), path)
                found += 1
            }
            for match in json.matches(of: #/"shapesRef":"([^"]+)"/#) {
                XCTAssertNotNil(backend.assetData(path: "\(api)/notes/\(id)/assets/shapes/\(match.1)"), String(match.1))
                found += 1
            }
        }
        XCTAssertGreaterThanOrEqual(found, 6)
    }

    func testNotesCanBeCreatedPinnedMovedRetitledAndDeleted() throws {
        let backend = DemoBackend(language: "en")
        let created = try XCTUnwrap(data(send(backend, "POST", "/notes", ["path": "/Notes/Work", "title": "Untitled note"])) as? [String: Any])
        let id = try XCTUnwrap(created["fileId"] as? Int)
        XCTAssertEqual(created["folder"] as? String, "/Notes/Work")
        XCTAssertEqual(send(backend, "POST", "/notes", ["path": "/Elsewhere"]).status, 400)

        XCTAssertEqual((try data(send(backend, "PUT", "/notes/\(id)/pin", ["pinned": "1"])) as? [String: Any])?["pinned"] as? Bool, true)
        XCTAssertEqual(send(backend, "PUT", "/notes/\(id)/move", ["folder": "/Notes/Nowhere"]).status, 400)
        XCTAssertEqual(send(backend, "PUT", "/notes/\(id)/move", ["folder": "/Notes/Travel"]).status, 200)
        XCTAssertEqual(send(backend, "PUT", "/notes/\(id)/demo-summary", ["title": "Shopping & more", "excerpt": "Milk + eggs"]).status, 200)

        let listed = try XCTUnwrap((data(send(backend, "GET", "/notes")) as? [[String: Any]])?.first { $0["fileId"] as? Int == id })
        XCTAssertEqual(listed["title"] as? String, "Shopping & more")
        XCTAssertEqual(listed["excerpt"] as? String, "Milk + eggs")
        XCTAssertEqual(listed["folder"] as? String, "/Notes/Travel")
        XCTAssertEqual(listed["pinned"] as? Bool, true)

        XCTAssertEqual(send(backend, "DELETE", "/notes/\(id)").status, 200)
        XCTAssertEqual(send(backend, "GET", "/notes/\(id)").status, 404)
    }

    func testRenamingAndDeletingANotebookTakesItsNotesAlong() throws {
        let backend = DemoBackend(language: "en")
        XCTAssertEqual(send(backend, "POST", "/notebooks", ["name": "Work", "parent": "/Notes"]).status, 409)
        XCTAssertEqual(send(backend, "POST", "/notebooks", ["name": "Archive", "parent": "/Notes"]).status, 201)
        XCTAssertEqual(send(backend, "PUT", "/notebooks/rename", ["path": "/Notes/Work", "newName": "Office"]).status, 200)
        var notebooks = try XCTUnwrap(data(send(backend, "GET", "/notebooks")) as? [[String: Any]]).compactMap { $0["path"] as? String }
        XCTAssertTrue(notebooks.contains("/Notes/Office/Projects"))
        XCTAssertFalse(notebooks.contains { $0.hasPrefix("/Notes/Work") })
        var notes = try XCTUnwrap(data(send(backend, "GET", "/notes")) as? [[String: Any]])
        XCTAssertTrue(notes.contains { $0["folder"] as? String == "/Notes/Office/Projects" })

        // A notebook can't move into itself; the default one can't be deleted.
        XCTAssertEqual(send(backend, "PUT", "/notebooks/move", ["path": "/Notes/Office", "parent": "/Notes/Office/Projects"]).status, 400)
        XCTAssertEqual(send(backend, "DELETE", "/notebooks", query: "path=%2FNotes").status, 400)

        XCTAssertEqual(send(backend, "DELETE", "/notebooks", query: "path=%2FNotes%2FOffice").status, 200)
        notebooks = try XCTUnwrap(data(send(backend, "GET", "/notebooks")) as? [[String: Any]]).compactMap { $0["path"] as? String }
        XCTAssertFalse(notebooks.contains { $0.hasPrefix("/Notes/Office") })
        notes = try XCTUnwrap(data(send(backend, "GET", "/notes")) as? [[String: Any]])
        XCTAssertEqual(notes.count, 6)
    }

    func testAnUploadIsStoredAndServedBack() throws {
        let backend = DemoBackend(language: "en")
        let boundary = "----NextNotesFormBoundaryx1"
        var body = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"pic ture.png\"\r\nContent-Type: image/png\r\n\r\n".utf8)
        let bytes = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0xFF])
        body.append(bytes)
        body.append(Data("\r\n--\(boundary)\r\nContent-Disposition: form-data; name=\"kind\"\r\n\r\nasset\r\n--\(boundary)--\r\n".utf8))
        let response = backend.respond(method: "POST", path: "\(api)/notes/1001/assets", query: nil, contentType: "multipart/form-data; boundary=\(boundary)", body: body)
        XCTAssertEqual(response.status, 201)
        let stored = try XCTUnwrap(data(response) as? [String: Any])
        XCTAssertEqual(stored["kind"] as? String, "asset")
        let url = try XCTUnwrap(stored["url"] as? String)
        let served = backend.respond(method: "GET", path: url, query: nil, contentType: nil, body: nil)
        XCTAssertEqual(served.status, 200)
        XCTAssertEqual(served.headers["Content-Type"], "image/png")
        XCTAssertEqual(served.body, bytes)
        // Another note's id doesn't reach it.
        XCTAssertNil(backend.assetData(path: url.replacingOccurrences(of: "/notes/1001/", with: "/notes/1002/")))
    }

    func testNothingOutsideTheNotesAPIIsAnswered() {
        let backend = DemoBackend(language: "en")
        XCTAssertEqual(backend.respond(method: "GET", path: "/ocs/v2.php/cloud/user", query: nil, contentType: nil, body: nil).status, 404)
        XCTAssertEqual(backend.respond(method: "GET", path: "/remote.php/dav/files/demo/", query: nil, contentType: nil, body: nil).status, 404)
    }
}

final class LocalizationTests: XCTestCase {
    private func german() throws -> Bundle {
        let path = try XCTUnwrap(Bundle.main.path(forResource: "de", ofType: "lproj"), "the app has no German localization")
        return try XCTUnwrap(Bundle(path: path))
    }

    func testGermanStringsResolve() throws {
        let de = try german()
        XCTAssertEqual(de.localizedString(forKey: "Sign In", value: nil, table: nil), "Anmelden")
        XCTAssertEqual(de.localizedString(forKey: "Try the Demo", value: nil, table: nil), "Demo ausprobieren")
        XCTAssertEqual(de.localizedString(forKey: "Server address", value: nil, table: nil), "Serveradresse")
        XCTAssertEqual(de.localizedString(forKey: "New Notebook", value: nil, table: nil), "Neues Notizbuch")
        // Product and placeholder names stay as they are.
        XCTAssertEqual(de.localizedString(forKey: "NextNotes", value: nil, table: nil), "NextNotes")
    }

    func testGermanStringsWithValuesAndPlurals() throws {
        let de = try german()
        let failed = String(format: de.localizedString(forKey: "Couldn't connect to %@. Check your connection and try again.", value: nil, table: nil), "cloud.example.com")
        XCTAssertEqual(failed, "Verbindung zu cloud.example.com nicht möglich. Prüfen Sie Ihre Verbindung und versuchen Sie es erneut.")
        let format = de.localizedString(forKey: "%lld images", value: nil, table: nil)
        XCTAssertEqual(String(format: format, locale: Locale(identifier: "de"), 1), "1 Bild")
        XCTAssertEqual(String(format: format, locale: Locale(identifier: "de"), 3), "3 Bilder")
    }

    /// Every string the code looks up has a German entry: a key missing
    /// from the catalog comes back unchanged, which this would catch for
    /// the strings built in code (SwiftUI literals are covered by the
    /// catalog's own list).
    func testNoGermanEntryIsMissingForTheStringsBuiltInCode() throws {
        let de = try german()
        let keys = [
            "That doesn't look like a server address.", "No Nextcloud server was found at that address.",
            "The sign-in wasn't completed in time. Please try again.", "Couldn't reach that server (%@).",
            "NextNotes isn't installed on %@. Ask the server's administrator to install the NextNotes app from the Nextcloud App Store.",
            "NextNotes on %@ isn't set up yet. Its administrator needs to finish the setup under Administration settings → NextNotes.",
            "this server", "your server", "Your session has ended. Please sign in again.", "Image", "Couldn't open “%@”",
            "The file couldn't be loaded. Check the connection and try again.",
        ]
        for key in keys {
            XCTAssertNotEqual(de.localizedString(forKey: key, value: "\u{1}missing", table: nil), "\u{1}missing", key)
            XCTAssertNotEqual(de.localizedString(forKey: key, value: nil, table: nil), key, key)
        }
    }
}
