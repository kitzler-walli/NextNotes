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
