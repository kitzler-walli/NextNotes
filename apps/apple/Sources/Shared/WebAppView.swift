import SwiftUI
import WebKit
#if os(macOS)
import QuickLookUI
#endif

/// Owns the WKWebView running the web UI - one per signed-in session.
@MainActor
final class WebAppController: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    let webView: WKWebView
    private let onSignOut: () -> Void
    private let attachments: AttachmentOpener

    /// `demo`: run on sample notes from this backend instead of a server.
    init(account: Account, config: ClientConfig, platform: String, demo: DemoBackend? = nil, onSignOut: @escaping () -> Void) {
        self.onSignOut = onSignOut
        self.attachments = AttachmentOpener(account: account, demo: demo)
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(AppSchemeHandler(account: account, demo: demo), forURLScheme: AppSchemeHandler.scheme)
        // Persistent storage: the web UI keeps its offline note copies and
        // outbox in IndexedDB (see web/src/offline). The demo keeps nothing.
        configuration.websiteDataStore = demo == nil ? TestRun.websiteDataStore : .nonPersistent()
        var host: [String: Any] = [
            "platform": platform,
            // The language the shell itself runs in, so the page's matches
            // (web/src reads NextNotesHost.language).
            "language": AppLanguage.current,
            "serverUrl": account.server.absoluteString,
            "wsUrl": config.collabWsUrl,
            "user": ["uid": config.user.uid, "displayName": config.user.displayName],
        ]
        if demo != nil {
            host["demo"] = true
        }
        let json = String(data: try! JSONSerialization.data(withJSONObject: host), encoding: .utf8)!
        configuration.userContentController.addUserScript(WKUserScript(source: "window.NextNotesHost = \(json);", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        #if os(iOS)
        configuration.allowsInlineMediaPlayback = true
        #endif

        #if os(macOS)
        let appWebView = AppWebView(frame: .zero, configuration: configuration)
        appWebView.quickLookPreview = attachments.quickLookPreview
        webView = appWebView
        #else
        webView = WKWebView(frame: .zero, configuration: configuration)
        #endif
        super.init()
        // A weak trampoline: the content controller retains its handlers.
        configuration.userContentController.add(WeakScriptMessageHandler(self), name: "nextnotes")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        #if DEBUG
        webView.isInspectable = true
        #endif
        #if os(iOS)
        // The page pads itself with env(safe-area-inset-*) (viewport-fit=cover).
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        webView.isOpaque = false
        #else
        webView.setValue(false, forKey: "drawsBackground")
        #endif
        var start = AppSchemeHandler.startURL
        #if DEBUG
        // NN_DEMO_NOTE=<id> opens that note right away (for screenshots).
        if let note = ProcessInfo.processInfo.environment["NN_DEMO_NOTE"], var components = URLComponents(url: start, resolvingAgainstBaseURL: false) {
            components.fragment = "note-\(note)"
            start = components.url ?? start
        }
        #endif
        webView.load(URLRequest(url: start))
    }

    /// Runs one of the web UI's commands (see App.exposeCommands()).
    func run(_ command: String) {
        webView.evaluateJavaScript("window.nextnotes && window.nextnotes.command(\(Self.jsString(command)))")
    }

    private static func jsString(_ value: String) -> String {
        let data = try! JSONSerialization.data(withJSONObject: [value])
        return String(String(data: data, encoding: .utf8)!.dropFirst().dropLast())
    }

    // MARK: Messages from the page (web/src/host.ts postToHost/openExternal)

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "openExternal":
            if let string = body["url"] as? String, let url = URL(string: string) {
                ExternalLinks.open(url)
            }
        case "openAttachment":
            if let string = body["url"] as? String, let url = URL(string: string) {
                attachments.open(url, filename: body["filename"] as? String ?? AttachmentOpener.filename(for: url))
            }
        case "quickLook":
            let url = (body["url"] as? String).flatMap(URL.init(string:))
            let data = (body["data"] as? String).flatMap { Data(base64Encoded: $0) }
            if url != nil || data != nil {
                attachments.quickLook(url, data: data, filename: body["filename"] as? String)
            }
        case "signOut":
            onSignOut()
        case "showLicenses":
            NotificationCenter.default.post(name: .showLicenses, object: nil)
        default:
            break
        }
    }

    // MARK: Navigation - the app never leaves its own UI

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else {
            decisionHandler(.cancel)
            return
        }
        // The main frame only ever shows the app page. Anything else of ours
        // there (an attachment link the page didn't handle) opens as a file -
        // loaded into the web view it would replace the app with no way back.
        if url.scheme == AppSchemeHandler.scheme, action.targetFrame?.isMainFrame ?? true, url.path != AppSchemeHandler.startURL.path, url.path != "/", !url.path.isEmpty {
            attachments.open(url, filename: AttachmentOpener.filename(for: url))
            decisionHandler(.cancel)
            return
        }
        if url.scheme == AppSchemeHandler.scheme || url.scheme == "about" || url.scheme == "blob" {
            decisionHandler(.allow)
            return
        }
        // Links in notes open in the browser.
        ExternalLinks.open(url)
        decisionHandler(.cancel)
    }

    /// window.open / target=_blank links.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if url.scheme == AppSchemeHandler.scheme {
                attachments.open(url, filename: AttachmentOpener.filename(for: url))
            } else {
                ExternalLinks.open(url)
            }
        }
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }
}

#if os(macOS)
/// The app's web view on the Mac; it is the first responder while a note is
/// being read, so it is what QuickLook's panel asks to control it.
final class AppWebView: WKWebView {
    weak var quickLookPreview: QuickLookPreview?

    override func acceptsPreviewPanelControl(_ panel: QLPreviewPanel!) -> Bool {
        quickLookPreview?.item != nil
    }

    override func beginPreviewPanelControl(_ panel: QLPreviewPanel!) {
        panel.dataSource = quickLookPreview
        panel.reloadData()
    }

    override func endPreviewPanelControl(_ panel: QLPreviewPanel!) {
        panel.dataSource = nil
        quickLookPreview?.didEndControl()
    }
}
#endif

/// The app's current localization as a BCP-47 tag ("en", "de"): what the
/// system picked from the languages the app ships, given the user's
/// preferences. The web UI and the demo's sample notes follow it.
enum AppLanguage {
    static var current: String { Bundle.main.preferredLocalizations.first ?? "en" }
}

extension Notification.Name {
    /// The page's "Open-source licences" menu entry (see LicensesView).
    static let showLicenses = Notification.Name("at.kw.nextnotes.showLicenses")
}

private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}

#if os(iOS)
struct WebAppView: UIViewRepresentable {
    let controller: WebAppController
    func makeUIView(context: Context) -> WKWebView { controller.webView }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
#else
struct WebAppView: NSViewRepresentable {
    let controller: WebAppController
    func makeNSView(context: Context) -> WKWebView { controller.webView }
    func updateNSView(_ view: WKWebView, context: Context) {}
}
#endif
