import AppKit
import SwiftUI

@main
struct NextNotesApp: App {
    @StateObject private var model = AppModel()
    /// The Mac app usually stays open: refresh offline copies periodically.
    private let refreshTimer = Timer.publish(every: 15 * 60, on: .main, in: .common).autoconnect()

    var body: some Scene {
        Window("NextNotes", id: "main") {
            RootView()
                .environmentObject(model)
                .frame(minWidth: 760, minHeight: 480)
                .onReceive(refreshTimer) { _ in Task { await model.backgroundRefresh() } }
                .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in model.appBecameActive() }
        }
        .defaultSize(width: 1280, height: 820)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Note") { model.webController?.run("newNote") }
                    .keyboardShortcut("n")
                Button("New Notebook") { model.webController?.run("newNotebook") }
                    .keyboardShortcut("n", modifiers: [.command, .shift])
            }
            CommandGroup(after: .textEditing) {
                Button("Search Notes") { model.webController?.run("find") }
                    .keyboardShortcut("f", modifiers: [.command, .option])
            }
            CommandGroup(after: .pasteboard) {
                Divider()
                // No shortcut: ⌘⌫ deletes to the start of the line while typing.
                Button("Delete Note…") { model.webController?.run("deleteNote") }
            }
            CommandGroup(before: .toolbar) {
                Button("Refresh") { model.webController?.run("refresh") }
                    .keyboardShortcut("r")
                Divider()
            }
            CommandGroup(after: .appSettings) {
                Button("Sign Out…") { model.webController?.run("signOut") }
                    .disabled(model.webController == nil)
            }
        }
    }
}

enum ExternalLinks {
    static func open(_ url: URL) {
        NSWorkspace.shared.open(url)
    }
}
