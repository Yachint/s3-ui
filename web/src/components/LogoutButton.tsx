import { logout } from "../api";
import { navigate } from "../nav";

export function LogoutButton() {
  async function handleLogout() {
    try {
      await logout();
    } catch (err) {
      // Navigate away regardless, but surface the failure — a failed logout
      // means the session cookie was NOT invalidated.
      console.error("Logout failed; session cookie may still be valid:", err);
    }
    navigate("/login");
  }

  return (
    <button type="button" className="btn btn-logout" onClick={handleLogout}>
      Log out
    </button>
  );
}
