import Foundation
#if os(iOS)
import QuickLook
import UIKit
#else
import AppKit
import QuickLookUI
#endif

/// Opens a note's attachment (PDF, video, Office file…) outside the web
/// view: takes it from the offline asset cache or downloads it with the
/// account's app password, writes it to a temporary file named like the
/// attachment, and shows it in QuickLook (iOS, with Done and Share) or its
/// default app (macOS). Loading it into the web view instead replaced the
/// app's UI with the file, and there was no way back.
@MainActor
final class AttachmentOpener: NSObject {
    private let account: Account
    private let demo: DemoBackend?
    private let cache: AssetDiskCache
    private let session: URLSession
    #if os(iOS)
    private var previewItem: URL?
    #else
    /// Drives the shared QuickLook panel; AppWebView hands it the panel.
    let quickLookPreview = QuickLookPreview()
    #endif

    init(account: Account, demo: DemoBackend? = nil, cache: AssetDiskCache = .shared) {
        self.account = account
        self.demo = demo
        self.cache = cache
        let configuration = URLSessionConfiguration.default
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        self.session = URLSession(configuration: configuration)
    }

    /// `appURL` is the attachment's URL as the page sees it (nextnotes-app://app/…).
    func open(_ appURL: URL, filename: String) {
        guard case .proxied(let target)? = AppSchemeHandler.route(for: appURL, server: account.server, bundledFiles: []) else { return }
        Task {
            do {
                let file = try Self.temporaryFile(named: filename, data: try await data(for: target))
                present(file)
            } catch {
                showError(filename)
            }
        }
    }

    /// Shows a note's image full size in QuickLook (Space on a selected image,
    /// see AnnotatedImageView.ts): an uploaded one by its URL, one still
    /// waiting to upload by the bytes the page sends along.
    func quickLook(_ appURL: URL?, data inline: Data?, filename: String?) {
        let key = appURL?.absoluteString
        #if os(macOS)
        // Space again on the same image closes the panel, like in Finder.
        if let key, quickLookPreview.isShowing(key) {
            quickLookPreview.close()
            return
        }
        #endif
        let name = filename ?? appURL.map(Self.filename(for:)) ?? String(localized: "Image")
        let target: URL?
        if inline == nil, let appURL {
            guard case .proxied(let proxied)? = AppSchemeHandler.route(for: appURL, server: account.server, bundledFiles: []) else { return }
            target = proxied
        } else {
            target = nil
        }
        Task {
            do {
                let bytes: Data
                if let inline {
                    bytes = inline
                } else if let target {
                    bytes = try await data(for: target)
                } else {
                    return
                }
                let file = try Self.temporaryFile(named: name, data: bytes)
                #if os(iOS)
                present(file)
                #else
                quickLookPreview.show(file, key: key)
                #endif
            } catch {
                showError(name)
            }
        }
    }

    /// A readable name for an attachment URL the page navigated to (the stored
    /// asset id is "<8 hex>-<original name>").
    nonisolated static func filename(for url: URL) -> String {
        let last = url.lastPathComponent.removingPercentEncoding ?? url.lastPathComponent
        return last.replacingOccurrences(of: #"^[0-9a-f]{8}-(?=.)"#, with: "", options: .regularExpression)
    }

    private func data(for target: URL) async throws -> Data {
        if let demo {
            guard let data = demo.assetData(path: target.path) else { throw URLError(.fileDoesNotExist) }
            return data
        }
        if let cached = cache.load(for: target) {
            return cached.body
        }
        var request = URLRequest(url: target)
        request.setValue(account.basicAuthorization, forHTTPHeaderField: "Authorization")
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            throw URLError(.badServerResponse)
        }
        if AppSchemeHandler.isCacheableAsset(target.path) {
            var headers: [String: String] = [:]
            for (key, value) in http.allHeaderFields {
                if let key = key as? String, let value = value as? String {
                    headers[key] = value
                }
            }
            cache.store(data, headers: headers, for: target)
        }
        return data
    }

    private static func temporaryFile(named filename: String, data: Data) throws -> URL {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("Attachments", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let safe = filename.replacingOccurrences(of: #"[/:\x00-\x1F]"#, with: "_", options: .regularExpression)
        let file = directory.appendingPathComponent(safe.isEmpty ? "Attachment" : safe)
        try data.write(to: file, options: .atomic)
        return file
    }

    #if os(iOS)
    private func present(_ file: URL) {
        previewItem = file
        let preview = QLPreviewController()
        preview.dataSource = self
        topViewController()?.present(preview, animated: true)
    }

    private func showError(_ filename: String) {
        let alert = UIAlertController(title: String(localized: "Couldn't open “\(filename)”"), message: String(localized: "The file couldn't be loaded. Check the connection and try again."), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .default))
        topViewController()?.present(alert, animated: true)
    }

    private func topViewController() -> UIViewController? {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
            ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        var top = scene?.keyWindow?.rootViewController ?? scene?.windows.first?.rootViewController
        while let presented = top?.presentedViewController {
            top = presented
        }
        return top
    }
    #else
    private func present(_ file: URL) {
        NSWorkspace.shared.open(file)
    }

    private func showError(_ filename: String) {
        let alert = NSAlert()
        alert.messageText = String(localized: "Couldn't open “\(filename)”")
        alert.informativeText = String(localized: "The file couldn't be loaded. Check the connection and try again.")
        alert.runModal()
    }
    #endif
}

#if os(macOS)
/// The Mac's QuickLook panel (QLPreviewPanel) showing one file. The panel
/// asks the responder chain for a controller; AppWebView answers with this
/// while it has something to show.
@MainActor
final class QuickLookPreview: NSObject, QLPreviewPanelDataSource {
    private(set) var item: URL?
    private var key: String?

    var panel: QLPreviewPanel? { QLPreviewPanel.sharedPreviewPanelExists() ? QLPreviewPanel.shared() : nil }

    func isShowing(_ key: String) -> Bool {
        self.key == key && panel?.isVisible == true && panel?.dataSource === self
    }

    func show(_ file: URL, key: String?) {
        item = file
        self.key = key
        guard let panel = QLPreviewPanel.shared() else { return }
        if panel.isVisible, panel.dataSource === self {
            panel.reloadData()
        } else {
            panel.makeKeyAndOrderFront(nil)
        }
    }

    func close() {
        panel?.orderOut(nil)
    }

    func didEndControl() {
        item = nil
        key = nil
    }

    nonisolated func numberOfPreviewItems(in panel: QLPreviewPanel!) -> Int {
        MainActor.assumeIsolated { item == nil ? 0 : 1 }
    }

    nonisolated func previewPanel(_ panel: QLPreviewPanel!, previewItemAt index: Int) -> QLPreviewItem! {
        MainActor.assumeIsolated { item.map { $0 as NSURL } }
    }
}
#endif

#if os(iOS)
extension AttachmentOpener: QLPreviewControllerDataSource {
    nonisolated func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

    nonisolated func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
        MainActor.assumeIsolated { (previewItem ?? URL(fileURLWithPath: "/")) as NSURL }
    }
}
#endif
