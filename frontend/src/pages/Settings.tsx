import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { GitBranch, Shield, LogOut, UserCircle, Palette, FolderOpen, FileCode, AlertTriangle, ScrollText } from 'lucide-react';
import { useAuthStore } from '../services/auth';
import clsx from 'clsx';
import { HELP_DOCS, isElectron } from '@verbweaver/shared';
import HelpButton from '../components/HelpButton';

// Check if we're in Electron

const settingsTabs = [
  { name: 'Profile', href: '/settings', icon: UserCircle, exact: true },
  { name: 'Appearance', href: '/settings/appearance', icon: Palette, exact: false },
  // Security is web-only; hide on Electron desktop
  ...(!isElectron() ? [{ name: 'Security', href: '/settings/security', icon: Shield, exact: false }] : []),
  { name: 'Project', href: '/settings/project', icon: FolderOpen, exact: false },
  { name: 'Collaboration', href: '/settings/collaboration', icon: GitBranch, exact: false },
  { name: 'Templates', href: '/settings/templates', icon: FileCode, exact: false },
  // Desktop checks the export tools here; both versions list the installed fonts (#52)
  { name: 'Dependencies', href: '/settings/dependencies', icon: AlertTriangle, exact: false },
  // Backend log for bug reports; desktop only. The server edition writes a normal application log instead (#207)
  ...(isElectron() ? [{ name: 'Console Log', href: '/settings/console-log', icon: ScrollText, exact: false }] : []),
];

export default function Settings() {
  const { logout } = useAuthStore();
  const location = useLocation();
  // Open the Settings guide at the section for the current tab (its heading slug: lower-cased, spaces to dashes)
  const currentPath = location.pathname.replace(/\/$/, '');
  const activeTab = settingsTabs.find((tab) => (tab.exact ? currentPath === tab.href : currentPath.startsWith(tab.href)));

  const handleLogout = async () => {
    await logout();
    window.location.href = '/login';
  };

  return (
    <div className="p-4 md:p-6 max-w-none w-full h-full flex flex-col md:flex-row md:space-x-6 overflow-hidden">
      <div className="md:w-1/4 mb-6 md:mb-0 md:max-h-[calc(100vh-2rem)] md:overflow-auto">
        <div className="flex items-center gap-1 mb-6">
          <h1 className="text-2xl font-bold text-foreground">Settings</h1>
          <HelpButton doc={HELP_DOCS.SETTINGS} label="Settings" section={activeTab?.name.toLowerCase().replace(/\s+/g, '-')} />
        </div>
        <nav className="space-y-1">
          {settingsTabs.map((tab) => (
            <NavLink
              key={tab.name}
              to={tab.href}
              end={tab.exact}
              className={({ isActive }) =>
                clsx(
                  'group flex items-center px-3 py-2 text-sm font-medium rounded-md transition-colors',
                  isActive
                    ? 'bg-primary/10 text-primary'
                    : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
                )
              }
            >
              <tab.icon className="mr-3 h-5 w-5" />
              {tab.name}
            </NavLink>
          ))}
        </nav>
        {!isElectron() && (
          <div className="mt-8">
            <button
              onClick={handleLogout}
              className="w-full flex items-center justify-center px-4 py-2 bg-destructive text-destructive-foreground rounded-md hover:bg-destructive/90 transition-colors text-sm font-medium"
            >
              <LogOut className="mr-2 h-4 w-4" /> Logout
            </button>
          </div>
        )}
      </div>

      <div className="md:w-3/4 flex-1 min-h-0 overflow-auto">
        <Outlet />
      </div>
    </div>
  );
} 