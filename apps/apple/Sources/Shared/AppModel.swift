import AuthenticationServices
import os
import SwiftUI
import WebKit

/// App state: signed out -> signing in -> running the web UI.
@MainActor
final class AppModel: ObservableObject {
    enum Phase {
        case signedOut
        case starting
        case ready(WebAppController)
        case failed(String)
    }

    @Published private(set) var phase: Phase = .signedOut
    @Published var signInError: String?
    @Published private(set) var signingIn = false

    private let store = AccountStore(key: TestRun.isActive ? "test-account" : "account")
    private let session = URLSession(configuration: .ephemeral)
    private var account: Account?
    private var loginTask: Task<Void, Never>?
    private var authSession: ASWebAuthenticationSession?
    private let presentationContext = PresentationContext()

    static let log = Logger(subsystem: "at.kw.nextnotes", category: "app")

    static var platform: String {
        #if os(iOS)
        return "ios"
        #else
        return "macos"
        #endif
    }

    private var userAgent: String {
        #if os(iOS)
        return "NextNotes (\(UIDevice.current.model))"
        #else
        return "NextNotes (Mac)"
        #endif
    }

    init() {
        #if DEBUG
        // UI testing / simulator runs: NN_TEST_SERVER, NN_TEST_USER and
        // NN_TEST_APP_PASSWORD sign in without the browser step.
        let env = ProcessInfo.processInfo.environment
        if let server = env["NN_TEST_SERVER"].flatMap(URL.init(string:)), let user = env["NN_TEST_USER"], let password = env["NN_TEST_APP_PASSWORD"] {
            store.save(Account(server: server, loginName: user, appPassword: password))
        }
        // NN_TEST_SHARE_TEXT: queue a share in the inbox exactly as the share
        // extension does (for testing the Mac hand-over without driving
        // another app's share menu).
        if let text = env["NN_TEST_SHARE_TEXT"] {
            try? SharedInbox.store(SharedContent(text: text, url: "", notebookPath: "/Notes", files: []), files: [])
        }
        // NN_DEMO=1 starts in the demo (for screenshots).
        if env["NN_DEMO"] == "1" {
            startDemo()
            return
        }
        #endif
        if let saved = store.load() {
            // Re-saving moves an account stored before the keychain group
            // existed into the group shared with the share extension.
            store.save(saved)
            account = saved
            Task { await start(saved) }
        }
    }

    var webController: WebAppController? {
        if case .ready(let controller) = phase { return controller }
        return nil
    }

    // MARK: Sign in (Login Flow v2)

    func signIn(serverText: String) {
        guard let server = LoginFlowV2.normalizeServer(serverText) else {
            signInError = LoginFlowV2.LoginError.invalidServer.localizedDescription
            return
        }
        signInError = nil
        signingIn = true
        loginTask?.cancel()
        loginTask = Task {
            defer { signingIn = false }
            let flow = LoginFlowV2(session: session, userAgent: userAgent)
            do {
                let start = try await flow.start(server: server)
                presentLogin(start.login)
                let credentials = try await flow.waitForCredentials(start)
                authSession?.cancel()
                authSession = nil
                let account = Account(server: credentials.server, loginName: credentials.loginName, appPassword: credentials.appPassword)
                store.save(account)
                self.account = account
                await self.start(account)
            } catch is CancellationError {
                authSession?.cancel()
            } catch {
                authSession?.cancel()
                Self.log.error("Sign-in failed: \(String(describing: error), privacy: .public)")
                if let loginError = error as? LoginFlowV2.LoginError {
                    signInError = loginError.errorDescription
                } else {
                    signInError = String(localized: "Couldn't reach that server (\(error.localizedDescription)).")
                }
            }
        }
    }

    func cancelSignIn() {
        loginTask?.cancel()
        authSession?.cancel()
        signingIn = false
    }

    /// The server's login page in the system browser sheet. Login Flow v2
    /// never redirects back to the app - the sheet is closed once polling
    /// sees the new app password (or the user cancels it).
    private func presentLogin(_ url: URL) {
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "nextnotes-login") { [weak self] _, error in
            Task { @MainActor in
                if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin, self?.webController == nil {
                    self?.cancelSignIn()
                }
            }
        }
        session.presentationContextProvider = presentationContext
        session.start()
        authSession = session
    }

    // MARK: Demo

    /// True while the app runs on the sample notes (see DemoBackend).
    @Published private(set) var isDemo = false

    /// Runs the app on sample notes, without a server or an account.
    func startDemo() {
        cancelSignIn()
        signInError = nil
        isDemo = true
        let config = ClientConfig(collabWsUrl: "", user: .init(uid: "demo", displayName: "Demo"))
        phase = .ready(WebAppController(account: DemoBackend.account, config: config, platform: Self.platform, demo: DemoBackend()) { [weak self] in
            self?.leaveDemo()
        })
    }

    /// Back to the sign-in screen; the demo's notes are gone with its web view.
    func leaveDemo() {
        isDemo = false
        phase = .signedOut
    }

    // MARK: Session

    private func start(_ account: Account) async {
        let api = ServerAPI(account: account, session: session)
        let cacheKey = "config.\(account.server.absoluteString).\(account.loginName)"
        if let cached = UserDefaults.standard.data(forKey: cacheKey).flatMap({ try? JSONDecoder().decode(ClientConfig.self, from: $0) }) {
            // Start from the last known configuration right away - on a weak
            // connection the request below can take minutes, and the web UI
            // works offline anyway. A changed configuration applies next start.
            launch(account, config: cached)
            do {
                let config = try await api.fetchConfig()
                if let data = try? JSONEncoder().encode(config) {
                    UserDefaults.standard.set(data, forKey: cacheKey)
                }
            } catch let error as URLError where error.code == .userAuthenticationRequired {
                sessionEnded()
            } catch {
                // Offline or slow - nothing to do.
            }
            return
        }
        phase = .starting
        do {
            let config = try await api.fetchConfig()
            if let data = try? JSONEncoder().encode(config) {
                UserDefaults.standard.set(data, forKey: cacheKey)
            }
            launch(account, config: config)
        } catch let error as URLError where error.code == .userAuthenticationRequired {
            sessionEnded()
        } catch ServerProblem.notInstalled {
            phase = .failed(String(localized: "NextNotes isn't installed on \(account.server.host ?? String(localized: "this server")). Ask the server's administrator to install the NextNotes app from the Nextcloud App Store."))
        } catch ServerProblem.notSetUp {
            phase = .failed(String(localized: "NextNotes on \(account.server.host ?? String(localized: "this server")) isn't set up yet. Its administrator needs to finish the setup under Administration settings → NextNotes."))
        } catch {
            phase = .failed(String(localized: "Couldn't connect to \(account.server.host ?? String(localized: "your server")). Check your connection and try again."))
        }
    }

    private func launch(_ account: Account, config: ClientConfig) {
        phase = .ready(WebAppController(account: account, config: config, platform: Self.platform) { [weak self] in
            Task { await self?.signOut() }
        })
        // Notes shared from other apps while offline (or, on the Mac, all
        // shares - see ShareViewController) are waiting in the app group.
        SharedInbox.observe { [weak self] in
            Task { await self?.sendSharedNotes() }
        }
        Task { await sendSharedNotes() }
    }

    /// The app password was revoked on the server.
    private func sessionEnded() {
        store.delete()
        account = nil
        signInError = String(localized: "Your session has ended. Please sign in again.")
        phase = .signedOut
    }

    /// Sends notes waiting in the share inbox and refreshes the list if any went out.
    func sendSharedNotes() async {
        // The inbox belongs to the real account; a test run only sends the
        // share it queued itself (NN_TEST_SHARE_TEXT).
        guard let account, !TestRun.isActive || ProcessInfo.processInfo.environment["NN_TEST_SHARE_TEXT"] != nil else { return }
        if await SharedInbox.flush(account: account) > 0 {
            webController?.run("refresh")
        }
    }

    /// The app came to the foreground: pick up shares and changes from other devices.
    func appBecameActive() {
        guard webController != nil else { return }
        Task { await sendSharedNotes() }
        webController?.run("refresh")
    }

    /// Background refresh (iOS BGAppRefreshTask, Mac timer): lets the web UI
    /// replay offline changes and update this device's offline copies.
    func backgroundRefresh() async {
        await sendSharedNotes()
        guard let controller = webController else { return }
        controller.run("refresh")
        // Give the page time to push/pull before the system suspends us.
        try? await Task.sleep(for: .seconds(20))
    }

    func retry() {
        if let account {
            Task { await start(account) }
        }
    }

    func signOut() async {
        if let account {
            await ServerAPI(account: account, session: session).revokeAppPassword()
        }
        store.delete()
        account = nil
        AssetDiskCache.shared.removeAll()
        // The offline note copies and outbox live in the web view's storage.
        await TestRun.websiteDataStore.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        phase = .signedOut
    }
}

/// A DEBUG run signed in from NN_TEST_SERVER/NN_TEST_USER/
/// NN_TEST_APP_PASSWORD (e.g. against the dev stack). Debug and release
/// builds share one keychain group and app container, so such a run keeps
/// its own keychain item and web data: it must neither replace the real
/// account's app password nor mix its offline copies with the real ones.
@MainActor
enum TestRun {
    static let isActive: Bool = {
        #if DEBUG
        return ProcessInfo.processInfo.environment["NN_TEST_SERVER"] != nil
        #else
        return false
        #endif
    }()

    private static let dataStoreID = UUID(uuidString: "6E4E5445-5354-4E4E-8000-000000000001")!

    static var websiteDataStore: WKWebsiteDataStore {
        isActive ? WKWebsiteDataStore(forIdentifier: dataStoreID) : .default()
    }
}

private final class PresentationContext: NSObject, ASWebAuthenticationPresentationContextProviding {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        #if os(iOS)
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? ASPresentationAnchor()
        #else
        return NSApplication.shared.keyWindow ?? ASPresentationAnchor()
        #endif
    }
}
