import type { RefObject } from "react";
import { useI18n } from "../../../i18n/I18nProvider";
import type { ImageRecord } from "../../../types/universal-gallery";

interface LightboxFilmstripProps {
  items: ImageRecord[];
  currentIndex: number;
  activeThumbRef: RefObject<HTMLButtonElement | null>;
  onNavigate: (index: number) => void;
}

export function LightboxFilmstrip({
  items,
  currentIndex,
  activeThumbRef,
  onNavigate,
}: LightboxFilmstripProps) {
  const { t } = useI18n();

  return (
    <div className="ue-lightbox-filmstrip" role="region" aria-label={t("imageFilmstrip")}>
      <div className="ue-lightbox-filmstrip-track">
        {items.map((navItem, idx) => {
          const isCurrent = idx === currentIndex;
          const thumb = navItem.thumb_url || navItem.url;
          return (
            <button
              key={navItem.relative_path || idx}
              ref={isCurrent ? activeThumbRef : undefined}
              type="button"
              className={`ue-lightbox-filmstrip-item ${isCurrent ? "is-active" : ""}`}
              onClick={() => onNavigate(idx)}
              title={navItem.title || navItem.filename}
              aria-label={navItem.title || navItem.filename}
            >
              <img src={thumb} alt={navItem.filename} loading="lazy" />
            </button>
          );
        })}
      </div>
    </div>
  );
}
