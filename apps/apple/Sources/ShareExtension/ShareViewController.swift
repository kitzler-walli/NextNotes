import SwiftUI

#if os(iOS)
import UIKit

/// Share extension entry point (NSExtensionPrincipalClass).
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let items = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        let model = ShareModel(items: items, viaInboxOnly: false) { [weak self] cancelled in
            if cancelled {
                self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
            } else {
                self?.extensionContext?.completeRequest(returningItems: nil)
            }
        }
        let host = UIHostingController(rootView: ShareView(model: model))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }
}
#else
import AppKit

/// Share extension entry point (NSExtensionPrincipalClass). On the Mac the
/// share goes through the app group inbox to the NextNotes app, which owns
/// the account (no shared keychain group needed).
final class ShareViewController: NSViewController {
    override func loadView() {
        let items = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        let model = ShareModel(items: items, viaInboxOnly: true) { [weak self] cancelled in
            if cancelled {
                self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
            } else {
                self?.extensionContext?.completeRequest(returningItems: nil)
            }
        }
        let host = NSHostingView(rootView: ShareView(model: model).frame(width: 420, height: 320))
        view = host
        preferredContentSize = NSSize(width: 420, height: 320)
    }
}
#endif
