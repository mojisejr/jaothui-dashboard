import { IoLogOut } from "react-icons/io5";
import { RiUserHeartFill } from "react-icons/ri";
import { WorkBell } from "~/components/work-center/Inbox";
import { useWork } from "~/components/work-center/WorkProvider";
import { useAuth } from "~/context/auth.context";

/**
 * Glass morphism header with brand and logout button
 * ใช้สำหรับ authenticated pages
 */
export default function Header() {
  const { logout } = useAuth();
  const owner = useWork()?.feed?.owner;

  const handleLogout = () => {
    logout();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      handleLogout();
    }
  };

  return (
    <header
      className={
        owner
          ? "glass-header sticky top-5 z-50 mx-4 w-auto rounded-3xl px-3 py-3 sm:px-6"
          : "glass-header sticky top-5 z-50 mx-5 w-auto rounded-3xl px-6 py-4"
      }
    >
      <nav className="mx-auto flex max-w-7xl items-center justify-between">
        <div className="flex items-center gap-3">
          <RiUserHeartFill
            className="text-3xl text-orange-400"
            aria-hidden="true"
          />
          <h1 className="text-xl font-bold text-white">Jaothui Dashboard</h1>
        </div>

        <WorkBell />
        <button
          onClick={handleLogout}
          onKeyDown={handleKeyDown}
          className={
            owner
              ? "grid h-11 w-11 shrink-0 place-content-center rounded-xl bg-red-500/20 text-white hover:bg-red-500/30"
              : "flex items-center gap-2 rounded-xl bg-red-500/20 px-4 py-2 text-white transition-all duration-300 hover:bg-red-500/30 hover:shadow-lg focus:outline-none focus:ring-2 focus:ring-red-500/50"
          }
          type="button"
        >
          <IoLogOut className="text-xl" aria-hidden="true" />
          <span className={owner ? "sr-only" : undefined}>Logout</span>
        </button>
      </nav>
    </header>
  );
}
