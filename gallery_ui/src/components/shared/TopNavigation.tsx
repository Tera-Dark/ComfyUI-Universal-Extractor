import { SafeReleaseNotes, safeExternalHref } from "./SafeReleaseNotes";
import { consumeReleaseNotice } from "../../utils/releaseNotice";
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import {
  Bell,
  ChevronDown,
  ExternalLink,
  LayoutGrid,
  Library,
  Loader2,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Settings,
  Sun,
  Wrench,
} from "lucide-react";

import { DisclosureMenu } from "./DisclosureMenu";
import { useI18n } from "../../i18n/I18nProvider";
import { galleryApi } from "../../services/galleryApi";
import type { Locale } from "../../i18n/translations";
import type { ReleaseNotesResponse, ThemeMode, UpdateStatus, WorkspaceTab } from "../../types/universal-gallery";
import { FloatingLayerPortal, useDismissableLayer, type FloatingMenuPosition } from "../../utils/interaction";

interface TopNavigationProps {
  activeTab: WorkspaceTab;
  showSearch?: boolean;
  onTabChange: (tab: WorkspaceTab) => void;
  searchValue: string;
  onSearchChange: (value: string) => void;
  onRefresh: () => void;
  sidebarCollapsed: boolean;
  onSidebarToggle: () => void;
  themeMode?: ThemeMode;
  onThemeModeChange?: (mode: ThemeMode) => void;
}

export const TopNavigation = ({
  activeTab,
  showSearch = true,
  onTabChange,
  searchValue,
  onSearchChange,
  onRefresh,
  sidebarCollapsed,
  onSidebarToggle,
  themeMode = "light",
  onThemeModeChange,
}: TopNavigationProps) => {
  const { locale, setLocale, t } = useI18n();
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [inputValue, setInputValue] = useState(searchValue);
  const [isComposing, setIsComposing] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [localNotes, setLocalNotes] = useState<ReleaseNotesResponse | null>(null);
  const [releaseNotice, setReleaseNotice] = useState(false);
  const [updateError, setUpdateError] = useState("");
  const [updateLoading, setUpdateLoading] = useState(false);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const [updatesPosition, setUpdatesPosition] = useState<FloatingMenuPosition>({ x: 12, y: 56 });
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const composingRef = useRef(false);
  const updatesButtonRef = useRef<HTMLButtonElement | null>(null);
  const searchEnabled = showSearch && activeTab === "library";
  const searchOpen = searchEnabled && (searchExpanded || Boolean(searchValue.trim()));
  const updateAvailable = Boolean(updateStatus?.update_available);

  const closeUpdates = useCallback(() => setUpdatesOpen(false), []);
  useDismissableLayer(updatesOpen, closeUpdates, { closeOnScroll: true });

  const loadUpdateStatus = useCallback(async (force = false) => {
    setUpdateLoading(true);
    setUpdateError("");
    try {
      const status = await galleryApi.getUpdateStatus(force);
      setUpdateStatus(status);
      setUpdateError(status.error || "");
    } catch (error) {
      setUpdateError(error instanceof Error ? error.message : t("updatesCheckFailed"));
    } finally {
      setUpdateLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadUpdateStatus(false);
  }, [loadUpdateStatus]);

  useEffect(() => {
    let disposed = false;
    if (typeof galleryApi.getReleaseNotes !== "function") return;
    void galleryApi.getReleaseNotes(locale).then((notes) => {
      if (disposed) return;
      setLocalNotes(notes);
      if (consumeReleaseNotice(notes.current_version)) setReleaseNotice(true);
    }).catch(() => undefined);
    return () => { disposed = true; };
  }, [locale]);

  useEffect(() => {
    if (!isComposing) {
      setInputValue(searchValue);
    }
  }, [isComposing, searchValue]);

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  useEffect(() => {
    if (!searchEnabled) {
      setSearchExpanded(false);
    }
  }, [searchEnabled]);

  const toggleLocale = () => {
    setLocale((locale === "zh-CN" ? "en" : "zh-CN") as Locale);
  };

  const toggleUpdates = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const rect = updatesButtonRef.current?.getBoundingClientRect();
    if (rect) {
      const popoverWidth = Math.min(400, window.innerWidth - 24);
      const popoverHeight = 560;
      const x = Math.max(12, Math.min(window.innerWidth - popoverWidth - 12, rect.right - popoverWidth));
      const y = Math.min(Math.max(12, window.innerHeight - popoverHeight - 12), rect.bottom + 8);
      setUpdatesPosition({ x, y });
    }
    setUpdatesOpen((current) => !current);
    setReleaseNotice(false);
  };

  const formatReleaseDate = (value: string) => {
    if (!value) {
      return "";
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return "";
    }
    return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(date);
  };

  return (
    <header className="ue-topbar">
      <div className="ue-topbar-brand">
        <button
          className="ue-topbar-icon-btn"
          onClick={onSidebarToggle}
          aria-label={t("navToggleSidebar")}
          title={t("navToggleSidebar")}
          data-tour-id="topbar-sidebar-toggle"
        >
          {sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </button>
        <img
          src={`${import.meta.env.BASE_URL}favicon.svg?v=ue-logo-20261212`}
          alt=""
          aria-hidden="true"
          className="ue-topbar-brand-icon"
          width={22}
          height={22}
        />
        <strong>Universal</strong>
        <span className="ue-topbar-scope">{t("topStatus", { tab: activeTab })}</span>
      </div>

      <DisclosureMenu tourId="workspace-switcher" label={t("workspaceSwitch")} icon={<><span>{t(activeTab === "gallery" ? "navGallery" : activeTab === "library" ? "navLibrary" : activeTab === "workbench" ? "navWorkbench" : "navSettings")}</span><ChevronDown size={14} /></>} className="ue-workspace-switcher">
      <nav className="ue-topbar-tabs" aria-label={t("workspaceSwitch")} data-tour-id="topbar-tabs">
        <button
          className={`ue-topbar-tab ${activeTab === "gallery" ? "active" : ""}`}
          onClick={() => onTabChange("gallery")}
          aria-current={activeTab === "gallery" ? "page" : undefined}
          aria-label={t("navGallery")} aria-describedby="ue-workspace-desc-gallery"
        >
          <LayoutGrid size={16} />
          <span className="ue-workspace-option-copy"><strong>{t("navGallery")}</strong><small id="ue-workspace-desc-gallery">{t("workspaceDesc_gallery")}</small></span>
        </button>
        <button
          className={`ue-topbar-tab ${activeTab === "library" ? "active" : ""}`}
          onClick={() => onTabChange("library")}
          aria-current={activeTab === "library" ? "page" : undefined}
          aria-label={t("navLibrary")} aria-describedby="ue-workspace-desc-library"
        >
          <Library size={16} />
          <span className="ue-workspace-option-copy"><strong>{t("navLibrary")}</strong><small id="ue-workspace-desc-library">{t("workspaceDesc_library")}</small></span>
        </button>
        <button
          className={`ue-topbar-tab ${activeTab === "workbench" ? "active" : ""}`}
          onClick={() => onTabChange("workbench")}
          aria-current={activeTab === "workbench" ? "page" : undefined}
          aria-label={t("navWorkbench")} aria-describedby="ue-workspace-desc-workbench"
        >
          <Wrench size={16} />
          <span className="ue-workspace-option-copy"><strong>{t("navWorkbench")}</strong><small id="ue-workspace-desc-workbench">{t("workspaceDesc_workbench")}</small></span>
        </button>
        <button
          className={`ue-topbar-tab ${activeTab === "settings" ? "active" : ""}`}
          onClick={() => onTabChange("settings")}
          aria-current={activeTab === "settings" ? "page" : undefined}
          aria-label={t("navSettings")} aria-describedby="ue-workspace-desc-settings"
        >
          <Settings size={16} />
          <span className="ue-workspace-option-copy"><strong>{t("navSettings")}</strong><small id="ue-workspace-desc-settings">{t("workspaceDesc_settings")}</small></span>
        </button>
      </nav>
      </DisclosureMenu>

      <div className="ue-topbar-tools">
        {searchEnabled ? (
          <div className={`ue-topbar-search-wrap ${searchOpen ? "is-open" : ""}`} data-tour-id="topbar-search">
            <button
              className={`ue-topbar-icon-btn ${searchOpen ? "is-active" : ""}`}
              onClick={() => setSearchExpanded((current) => !current)}
              aria-label={t("navToggleSearch")}
              title={t("navToggleSearch")}
            >
              <Search size={16} />
            </button>

            <label className="ue-topbar-search" htmlFor="ue-topbar-search">
              <input
                ref={searchInputRef}
                id="ue-topbar-search"
                value={inputValue}
                placeholder={t("navSearchLibraryPlaceholder")}
                onCompositionStart={() => { composingRef.current = true; setIsComposing(true); }}
                onCompositionEnd={(event) => {
                  composingRef.current = false;
                  setIsComposing(false);
                  setInputValue(event.currentTarget.value);
                  onSearchChange(event.currentTarget.value);
                }}
                onChange={(event) => {
                  setInputValue(event.target.value);
                  if (!composingRef.current && !(event.nativeEvent as InputEvent).isComposing) {
                    onSearchChange(event.target.value);
                  }
                }}
              />
            </label>
          </div>
        ) : null}

        {onThemeModeChange ? (() => {
          const nextMode: ThemeMode = themeMode === "light" ? "dark" : themeMode === "dark" ? "system" : "light";
          const modeLabel = t(themeMode === "dark" ? "themeDark" : themeMode === "system" ? "themeSystem" : "themeLight");
          const label = t("themeToggleLabel", { name: modeLabel });
          return (
            <button
              className="ue-topbar-icon-btn ue-theme-toggle"
              onClick={() => onThemeModeChange(nextMode)}
              aria-label={label}
              title={label}
            >
              {themeMode === "dark" ? <Moon size={16} /> : themeMode === "system" ? <Monitor size={16} /> : <Sun size={16} />}
            </button>
          );
        })() : null}

        <button
          className="ue-topbar-icon-btn ue-locale-toggle"
          onClick={toggleLocale}
          aria-label={t("navLanguage")}
          title={locale === "zh-CN" ? t("navSwitchToEnglish") : t("navSwitchToChinese")}
          data-tour-id="topbar-language"
        >
          <span>{locale === "zh-CN" ? t("navLanguageZhShort") : t("navLanguageEnShort")}</span>
        </button>

        <button
          className="ue-topbar-icon-btn"
          onClick={onRefresh}
          aria-label={t("navRefresh")}
          title={t("navRefresh")}
          data-tour-id="topbar-refresh"
        >
          <RefreshCw size={16} />
        </button>

        {releaseNotice && <button className="ue-release-notice" onClick={toggleUpdates}>
          {t("updatesInstalledNotes", { version: localNotes?.current_version || "" })}
        </button>}
        <button
          ref={updatesButtonRef}
          className={`ue-topbar-icon-btn ue-update-bell ${updatesOpen ? "is-open" : ""} ${updateAvailable ? "has-update" : ""}`}
          onClick={toggleUpdates}
          aria-label={t("updatesTitle")}
          title={t("updatesTitle")}
          data-tour-id="topbar-updates"
        >
          <Bell size={16} />
          {updateAvailable && <span className="ue-update-dot" aria-hidden="true" />}
        </button>
      </div>

      {updatesOpen && (
        <FloatingLayerPortal>
          <section
            className="ue-update-popover"
            style={{ left: updatesPosition.x, top: updatesPosition.y }}
            onClick={(event) => event.stopPropagation()}
            aria-label={t("updatesTitle")}
          >
            <header className="ue-update-popover-head">
              <div>
                <strong>{t("updatesTitle")}</strong>
                <span>{t(updateLoading ? "updatesChecking" : updateError ? "updatesCheckFailed" :
                  updateStatus?.check_status === "preview" ? "updatesPreview" :
                  updateAvailable ? "updatesAvailable" : updateStatus?.check_status === "cached" ? "updatesCached" :
                  updateStatus ? "updatesCurrent" : "updatesLocalOnly")}</span>
              </div>
              <button
                type="button"
                className="ue-icon-action"
                onClick={() => void loadUpdateStatus(true)}
                disabled={updateLoading}
                aria-label={t("updatesCheckNow")}
                title={t("updatesCheckNow")}
              >
                {updateLoading ? <Loader2 className="ue-spin" size={16} /> : <RefreshCw size={16} />}
              </button>
            </header>

            <div className="ue-update-version-box">
              <div>
                <span>{t("updatesCurrentVersion")}</span>
                <strong>{localNotes?.current_version || updateStatus?.current_version || "-"}</strong>
              </div>
              <div>
                <span>{t("updatesLatestVersion")}</span>
                <strong className={updateAvailable ? "is-new" : ""}>{updateStatus?.latest_version || "-"}</strong>
              </div>
              <a
                className="ue-secondary-btn"
                href={safeExternalHref(updateStatus?.release_url || updateStatus?.repository_url || "https://github.com/Tera-Dark/ComfyUI-Universal-Extractor")}
                target="_blank"
                rel="noreferrer"
              >
                <ExternalLink size={16} />
                <span>{t("updatesOpenGithub")}</span>
              </a>
            </div>

            {updateError && <p className="ue-update-error">{updateError}</p>}

            <div className="ue-update-log">
              <h2>{t("updatesChangelog")}</h2>
              {updateStatus?.last_success_at ? <small>{t("updatesLastSuccess")}: {new Date(updateStatus.last_success_at * 1000).toLocaleString(locale)}</small> : null}
              {(() => {
                const installed = localNotes?.current_version || updateStatus?.current_version;
                const releases = [...(localNotes?.releases || [])];
                for (const remote of updateStatus?.releases || []) {
                  if (!releases.some((note) => note.version === remote.version)) releases.push(remote);
                }
                releases.sort((a, b) => Number(b.version === installed) - Number(a.version === installed));
                return releases.length ? releases.map((release) => (
                  <details key={release.version} className="ue-update-release" open={release.version === installed || undefined}>
                    <summary className="ue-update-release-title">
                      <strong>{release.version === installed ? t("updatesInstalled") : t(updateAvailable && release.version === updateStatus?.latest_version ? "updatesAvailable" : "updatesHistory")} · {release.name || release.version}</strong>
                      <span>{formatReleaseDate(release.published_at)}</span>
                    </summary>
                    <SafeReleaseNotes body={release.body || t("updatesNoChangelog")} />
                  </details>
                )) : <p className="ue-update-empty">{updateLoading ? t("updatesChecking") : t("updatesNoChangelog")}</p>;
              })()}

            </div>
          </section>
        </FloatingLayerPortal>
      )}
    </header>
  );
};
