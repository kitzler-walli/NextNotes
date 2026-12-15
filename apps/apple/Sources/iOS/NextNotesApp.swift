import BackgroundTasks
import SwiftUI
import UIKit

@main
struct NextNotesApp: App {
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    static let refreshTaskIdentifier = "at.kw.nextnotes.refresh"

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                model.appBecameActive()
            case .background:
                Self.scheduleRefresh()
            default:
                break
            }
        }
        .backgroundTask(.appRefresh(Self.refreshTaskIdentifier)) {
            Self.scheduleRefresh()
            await model.backgroundRefresh()
        }
    }

    /// Keeps offline copies current: iOS decides when (roughly hourly at best).
    nonisolated static func scheduleRefresh() {
        let request = BGAppRefreshTaskRequest(identifier: refreshTaskIdentifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 30 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }
}

enum ExternalLinks {
    static func open(_ url: URL) {
        UIApplication.shared.open(url)
    }
}
