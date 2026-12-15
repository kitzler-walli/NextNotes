export {};

declare global {
	interface Window {
		OC?: {
			generateUrl?: (url: string) => string;
			requestToken?: string;
			getCurrentUser?: () => { uid: string; displayName: string } | null;
		};
	}
}
