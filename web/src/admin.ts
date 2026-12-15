import { loadState } from "./initialState";
import { h } from "./ui/dom";
import "./admin.css";
import { t } from "./i18n";

/**
 * Administration settings -> NextNotes (Settings\AdminSettings.php): the
 * two values the app shares with its sync server, and a check of each
 * part of the setup, so an administrator who installed the app from the
 * App Store can see what is still missing.
 */
interface AdminState {
	collabWsUrl: string;
	hasSecret: boolean;
	fileTypeRegistered: boolean;
	fileTypePath: string;
}

const INSTALL_GUIDE = "https://github.com/kitzler-walli/NextNotes/blob/master/docs/INSTALL.md";
const CONNECT_TIMEOUT_MS = 6000;

type Status = "ok" | "missing" | "error" | "busy";

async function call<T>(method: "POST" | "PUT", path: string, body?: Record<string, string>): Promise<T> {
	const res = await fetch(`${window.OC?.generateUrl?.(`/apps/nextnotes${path}`) ?? `/index.php/apps/nextnotes${path}`}`, {
		method,
		headers: { "Content-Type": "application/json", requesttoken: window.OC?.requestToken ?? "" },
		body: body ? JSON.stringify(body) : undefined,
	});
	const data = (await res.json().catch(() => ({}))) as T & { message?: string };
	if (!res.ok) {
		throw new Error(data.message ?? t("The server answered {status}.", { status: res.status }));
	}
	return data;
}

function absoluteWsUrl(configured: string): string {
	if (configured.startsWith("/")) {
		return `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}${configured}`;
	}
	return configured;
}

/** Opens (and closes) a WebSocket: proves the address reaches the sync
 * server through every proxy on the way, upgrade included. */
function canConnect(url: string): Promise<boolean> {
	return new Promise((resolve) => {
		let socket: WebSocket;
		try {
			socket = new WebSocket(url);
		} catch {
			resolve(false);
			return;
		}
		const finish = (ok: boolean) => {
			window.clearTimeout(timer);
			socket.onopen = socket.onerror = socket.onclose = null;
			socket.close();
			resolve(ok);
		};
		const timer = window.setTimeout(() => finish(false), CONNECT_TIMEOUT_MS);
		socket.onopen = () => finish(true);
		socket.onerror = () => finish(false);
		socket.onclose = () => finish(false);
	});
}

function step(title: string): { root: HTMLElement; setStatus(status: Status, text: string): void; body: HTMLElement } {
	const badge = h("span", { class: "nn-admin__status" });
	const body = h("div", { class: "nn-admin__body" });
	const root = h("div", { class: "nn-admin__step" }, h("h3", {}, title, badge), body);
	return {
		root,
		body,
		setStatus(status, text) {
			badge.className = `nn-admin__status nn-admin__status--${status}`;
			badge.textContent = text;
		},
	};
}

function mount(root: HTMLElement): void {
	const state = loadState<AdminState>("nextnotes", "admin");
	let wsUrl = state.collabWsUrl;

	const guide = h("a", { href: INSTALL_GUIDE, target: "_blank", rel: "noreferrer noopener", text: t("Installation guide") });
	root.append(
		h("h2", { text: "NextNotes" }),
		h(
			"p",
			{ class: "settings-hint" },
			t("NextNotes needs its sync server: a small service that runs next to Nextcloud and keeps notes in step between devices. This page holds the two values it shares with the app."),
			" ",
			guide,
		),
	);

	// 1. Shared secret
	const secret = step(t("1. Shared secret"));
	const secretButton = h("button", { type: "button" });
	const secretReveal = h("div", { class: "nn-admin__reveal", hidden: true });
	const renderSecret = (hasSecret: boolean) => {
		secret.setStatus(hasSecret ? "ok" : "missing", hasSecret ? t("Set") : t("Not set"));
		secretButton.textContent = hasSecret ? t("Create a new secret") : t("Create secret");
		secretButton.className = hasSecret ? "" : "primary";
	};
	let hasSecret = state.hasSecret;
	renderSecret(hasSecret);
	secretButton.addEventListener("click", async () => {
		if (hasSecret && !window.confirm(t("Create a new secret? Notes can't be opened until the sync server has been restarted with the new one."))) {
			return;
		}
		secretButton.disabled = true;
		try {
			const { sharedSecret } = await call<{ sharedSecret: string }>("POST", "/admin/secret");
			hasSecret = true;
			renderSecret(true);
			const field = h("input", { type: "text", readonly: true, value: sharedSecret, class: "nn-admin__secret", "aria-label": t("Shared secret") });
			const copy = h("button", { type: "button", text: t("Copy") });
			copy.addEventListener("click", async () => {
				await navigator.clipboard.writeText(sharedSecret);
				copy.textContent = t("Copied");
			});
			secretReveal.replaceChildren(
				h("p", { text: t("Give this value to the sync server as NEXTNOTES_SHARED_SECRET and restart it. It is shown only now.") }),
				h("div", { class: "nn-admin__row" }, field, copy),
			);
			secretReveal.hidden = false;
			field.select();
		} catch (error) {
			secret.setStatus("error", (error as Error).message);
		} finally {
			secretButton.disabled = false;
		}
	});
	secret.body.append(
		h("p", { class: "settings-hint", text: t("The app and the sync server prove to each other who they are with this secret. It is stored encrypted and never shown again.") }),
		secretButton,
		secretReveal,
	);

	// 3. Connection (declared before 2, which re-runs it after saving)
	const connection = step(t("3. Connection"));
	const checkButton = h("button", { type: "button", text: t("Check again") });
	const checkConnection = async () => {
		if (!wsUrl) {
			connection.setStatus("missing", t("Enter the address first"));
			return;
		}
		connection.setStatus("busy", t("Checking…"));
		checkButton.disabled = true;
		const ok = await canConnect(absoluteWsUrl(wsUrl));
		checkButton.disabled = false;
		connection.setStatus(ok ? "ok" : "error", ok ? t("Sync server reachable") : t("Not reachable from this browser"));
		connectionHelp.hidden = ok;
	};
	checkButton.addEventListener("click", () => void checkConnection());
	const connectionHelp = h("p", {
		class: "settings-hint",
		hidden: true,
		text: t("Check that the sync server is running, and that your reverse proxy forwards this address to it including the WebSocket upgrade (see the installation guide, step 5)."),
	});
	connection.body.append(
		h("p", { class: "settings-hint", text: t("Opens a connection to the address above, the way a browser does when a note is opened. It does not test the secret.") }),
		checkButton,
		connectionHelp,
	);

	// 2. Address
	const address = step(t("2. Sync server address"));
	const urlField = h("input", { type: "text", value: wsUrl, placeholder: "/notes-sync", class: "nn-admin__url", "aria-label": t("Sync server address") });
	const saveButton = h("button", { type: "button", text: t("Save") });
	const renderAddress = () => address.setStatus(wsUrl ? "ok" : "missing", wsUrl ? t("Set") : t("Not set"));
	renderAddress();
	const save = async () => {
		saveButton.disabled = true;
		try {
			const saved = await call<{ collabWsUrl: string }>("PUT", "/admin/collab-url", { collabWsUrl: urlField.value });
			wsUrl = saved.collabWsUrl;
			urlField.value = wsUrl;
			renderAddress();
			void checkConnection();
		} catch (error) {
			address.setStatus("error", (error as Error).message);
		} finally {
			saveButton.disabled = false;
		}
	};
	saveButton.addEventListener("click", () => void save());
	urlField.addEventListener("keydown", (event) => {
		if (event.key === "Enter") {
			void save();
		}
	});
	address.body.append(
		h("p", {
			class: "settings-hint",
			text: t("Where browsers and the apps reach the sync server: a path on this Nextcloud address that your reverse proxy forwards to it (for example /notes-sync), or a full address starting with wss://."),
		}),
		h("div", { class: "nn-admin__row" }, urlField, saveButton),
	);

	// 4. File type
	const fileType = step(t("4. File type"));
	const registerButton = h("button", { type: "button", text: t("Register") });
	const manual = h("div", { hidden: true });
	const renderFileType = (registered: boolean) => {
		fileType.setStatus(registered ? "ok" : "missing", registered ? t("Registered") : t("Not registered"));
		registerButton.hidden = registered;
	};
	renderFileType(state.fileTypeRegistered);
	registerButton.addEventListener("click", async () => {
		registerButton.disabled = true;
		try {
			const { fileTypeRegistered } = await call<{ fileTypeRegistered: boolean }>("POST", "/admin/file-type");
			renderFileType(fileTypeRegistered);
			if (!fileTypeRegistered) {
				manual.replaceChildren(
					h("p", { text: t("Nextcloud can't write {path}. Add this entry to that file by hand:", { path: state.fileTypePath }) }),
					h("pre", { text: '{\n    "nnote": ["application/x-nextnotes", null]\n}' }),
				);
				manual.hidden = false;
			}
		} catch (error) {
			fileType.setStatus("error", (error as Error).message);
		} finally {
			registerButton.disabled = false;
		}
	});
	fileType.body.append(
		h("p", { class: "settings-hint", text: t("Notes are .nnote files. Nextcloud has to know the file type to show previews and to open notes from the Files app and from shared links.") }),
		registerButton,
		manual,
	);

	root.append(secret.root, address.root, connection.root, fileType.root);
	void checkConnection();
}

const root = document.getElementById("nextnotes-admin");
if (root) {
	mount(root);
}
