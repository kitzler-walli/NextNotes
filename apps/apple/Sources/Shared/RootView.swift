import SwiftUI

/// Sign-in screen, or the web UI once signed in.
struct RootView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        switch model.phase {
        case .signedOut:
            SignInView()
        case .starting:
            ProgressView()
                .controlSize(.large)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .ready(let controller):
            WebAppView(controller: controller)
                .ignoresSafeArea()
        case .failed(let message):
            VStack(spacing: 16) {
                Image(systemName: "wifi.exclamationmark")
                    .font(.system(size: 44))
                    .foregroundStyle(.secondary)
                Text(message)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 360)
                Button("Try Again") { model.retry() }
                    .buttonStyle(.borderedProminent)
            }
            .padding()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

struct SignInView: View {
    @EnvironmentObject private var model: AppModel
    @State private var server = ""
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 20) {
            Image(systemName: "note.text")
                .font(.system(size: 56, weight: .light))
                .foregroundStyle(.tint)
            VStack(spacing: 6) {
                Text("NextNotes")
                    .font(.largeTitle.bold())
                Text("Your notes, stored in your own Nextcloud.")
                    .foregroundStyle(.secondary)
            }
            VStack(alignment: .leading, spacing: 8) {
                Text("Server address")
                    .font(.subheadline.weight(.semibold))
                TextField("cloud.example.com", text: $server)
                    .textFieldStyle(.roundedBorder)
                    .focused($focused)
                    .onSubmit(submit)
                    .disabled(model.signingIn)
                    #if os(iOS)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .textContentType(.URL)
                    #endif
                if let error = model.signInError {
                    Text(error)
                        .font(.callout)
                        .foregroundStyle(.red)
                }
            }
            if model.signingIn {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Waiting for you to sign in…")
                        .foregroundStyle(.secondary)
                    Button("Cancel") { model.cancelSignIn() }
                }
            } else {
                Button(action: submit) {
                    Text("Sign In")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(server.trimmingCharacters(in: .whitespaces).isEmpty)
                .keyboardShortcut(.defaultAction)
            }
            Text("You'll sign in on your server's own login page. NextNotes never sees your password.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .padding(32)
        .frame(maxWidth: 420)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onAppear { focused = true }
    }

    private func submit() {
        model.signIn(serverText: server)
    }
}
