import { Search, X } from "lucide-react";
import { useI18n } from "../../../i18n/I18nProvider";
import type { ImageRecord } from "../../../types/universal-gallery";

interface ImageComparePickerProps {
  compareItems: ImageRecord[];
  leftPath: string;
  rightPath: string | null;
  search: string;
  onSearchChange: (value: string) => void;
  onSelect: (relativePath: string) => void;
  onClose: () => void;
}

export function ImageComparePicker({
  compareItems,
  leftPath,
  rightPath,
  search,
  onSearchChange,
  onSelect,
  onClose,
}: ImageComparePickerProps) {
  const { t } = useI18n();
  const query = search.trim().toLowerCase();
  const filteredCompareItems = query
    ? compareItems.filter((item) => (
      item.filename.toLowerCase().includes(query) ||
      (item.title || "").toLowerCase().includes(query) ||
      item.relative_path.toLowerCase().includes(query)
    ))
    : compareItems;

  return (
    <div
      className="ue-lightbox-compare-picker"
      role="dialog"
      aria-label={t("detailComparePick")}
      onClick={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <div className="ue-lightbox-compare-picker-head">
        <label className="ue-lightbox-compare-search">
          <Search size={14} />
          <input
            type="search"
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={t("detailCompareSearchPlaceholder")}
            autoFocus
          />
        </label>
        <button
          type="button"
          className="ue-lightbox-compare-icon-btn"
          onClick={onClose}
          aria-label={t("modalClose")}
        >
          <X size={14} />
        </button>
      </div>
      <div className="ue-lightbox-compare-picker-grid">
        {filteredCompareItems.length ? filteredCompareItems.map((candidate) => {
          const isLeft = candidate.relative_path === leftPath;
          const isRight = candidate.relative_path === rightPath;
          return (
            <button
              key={candidate.relative_path}
              type="button"
              className={`ue-lightbox-compare-option ${isRight ? "is-selected" : ""} ${isLeft ? "is-left" : ""}`}
              onClick={() => onSelect(candidate.relative_path)}
              title={candidate.filename}
            >
              <div className="ue-lightbox-compare-option-thumb">
                <img src={candidate.thumb_url || candidate.url} alt={candidate.filename} loading="lazy" />
                {isLeft ? <span className="ue-lightbox-compare-option-tag">{t("detailCompareLeftBadge")}</span> : null}
                {isRight ? <span className="ue-lightbox-compare-option-tag is-right">{t("detailCompareRightBadge")}</span> : null}
              </div>
              <span className="ue-lightbox-compare-option-name">{candidate.filename}</span>
            </button>
          );
        }) : (
          <p className="ue-lightbox-compare-picker-empty">{t("detailCompareEmpty")}</p>
        )}
      </div>
    </div>
  );
}
