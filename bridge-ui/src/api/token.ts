/**
 * The bridge's token. `naavik bridge` opens the UI at `/#token=...`: a
 * fragment is never sent to a server. The token moves to sessionStorage
 * (this tab only, gone when it closes) and out of the address, so it is
 * neither bookmarked nor shown.
 */

const KEY = "naavik.bridge.token";

export function bridgeToken(): string | null {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const given = fragment.get("token");
  if (!given) return sessionStorage.getItem(KEY);
  sessionStorage.setItem(KEY, given);
  fragment.delete("token");
  const rest = fragment.toString();
  const { pathname, search } = window.location;
  window.history.replaceState(window.history.state, "", `${pathname}${search}${rest ? `#${rest}` : ""}`);
  return given;
}
