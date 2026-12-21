import { getBundledModels, isGeneratedProvider } from "../models";
import type { Model } from "../types";
import { resolveCatalogPolicy } from "./catalog-policy";

const bundledHosts = new Map<string, string | null>();

/** Hostname of the provider's bundled base URL; every provider bundles one origin. */
function bundledHost(provider: string): string | null {
	let host = bundledHosts.get(provider);
	if (host !== undefined) return host;
	host = null;
	if (isGeneratedProvider(provider)) {
		for (const row of getBundledModels(provider)) {
			try {
				host = new URL(row.baseUrl).hostname;
				break;
			} catch {}
		}
	}
	bundledHosts.set(provider, host);
	return host;
}

/**
 * Whether {@link url} is HTTPS to {@link model}'s provider's own endpoint: the
 * host of its bundled base URL or one of its `endpoint-hosts`. A custom model
 * or provider override that keeps a catalog provider id but points `baseUrl`
 * at a gateway, proxy, or local server is not.
 */
export function isCatalogEndpointUrl(model: Model, url: string | undefined): boolean {
	if (!url) return false;
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}
	if (parsed.protocol !== "https:") return false;
	if (parsed.hostname === bundledHost(model.provider)) return true;
	// The rule compiler validates `endpoint-hosts` as an array of strings.
	const hosts = resolveCatalogPolicy(model).endpointHosts as readonly string[] | undefined;
	return hosts?.some(host => matchesEndpointHost(parsed.hostname, host)) === true;
}

function matchesEndpointHost(hostname: string, host: string): boolean {
	const placeholder = "{location}";
	if (!host.startsWith(placeholder)) return hostname === host;
	const suffix = host.slice(placeholder.length);
	if (!hostname.endsWith(suffix) || hostname.indexOf(".") > 63) return false;
	const location = hostname.slice(0, hostname.length - suffix.length);
	return /^[a-z]+-[a-z]+[0-9]+$/.test(location);
}
