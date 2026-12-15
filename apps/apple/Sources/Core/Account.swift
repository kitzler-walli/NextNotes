import Foundation
import Security

/// The signed-in Nextcloud account: server plus an app password from
/// Login Flow v2 (never the user's real password).
struct Account: Codable, Equatable {
    var server: URL
    var loginName: String
    var appPassword: String

    /// `Authorization` header value for requests to the server.
    var basicAuthorization: String {
        "Basic " + Data("\(loginName):\(appPassword)".utf8).base64EncodedString()
    }
}

/// Stores the account in the Keychain (generic password item).
struct AccountStore {
    var service = "at.kw.nextnotes"
    var key = "account"

    func load() -> Account? {
        for dataProtection in Self.keychainModes {
            var query = baseQuery(dataProtection: dataProtection)
            query[kSecReturnData as String] = true
            query[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: AnyObject?
            if SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data {
                return try? JSONDecoder().decode(Account.self, from: data)
            }
        }
        return nil
    }

    @discardableResult
    func save(_ account: Account) -> Bool {
        guard let data = try? JSONEncoder().encode(account) else { return false }
        delete()
        for dataProtection in Self.keychainModes {
            var item = baseQuery(dataProtection: dataProtection, forWriting: true)
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
            let status = SecItemAdd(item as CFDictionary, nil)
            if status == errSecSuccess {
                return true
            }
            // An ad-hoc signed build (local Debug on the Mac) has no team and
            // so no access to the data protection keychain - use the
            // login keychain there instead.
            if status != errSecMissingEntitlement {
                return false
            }
        }
        return false
    }

    func delete() {
        for dataProtection in Self.keychainModes {
            SecItemDelete(baseQuery(dataProtection: dataProtection) as CFDictionary)
        }
    }

    /// The data protection keychain (same behaviour as iOS) first; on the
    /// Mac also the login keychain as a fallback.
    private static var keychainModes: [Bool] {
        #if os(macOS)
        return [true, false]
        #else
        return [true]
        #endif
    }

    private func baseQuery(dataProtection: Bool, forWriting: Bool = false) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]
        if dataProtection {
            query[kSecUseDataProtectionKeychain as String] = true
            // Written into the keychain group shared with the share
            // extension; reads without a group find it in any of the app's
            // groups (including items saved before the group existed).
            if forWriting, let group = Self.sharedAccessGroup {
                query[kSecAttrAccessGroup as String] = group
            }
        }
        return query
    }

    /// "<TeamID>.at.kw.nextnotes.shared" - set via Info.plist from the
    /// build settings; nil in builds without a team (ad-hoc Mac debug).
    static var sharedAccessGroup: String? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "NNKeychainGroup") as? String, !group.isEmpty, !group.hasPrefix(".") else {
            return nil
        }
        return group
    }
}
