import { useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  Bookmark,
  BookmarkPlus,
  Compass,
  Copy,
  ExternalLink,
  Gauge,
  Globe2,
  Images,
  Link2,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  ToggleLeft,
  ToggleRight,
  Trash2,
  Wand2,
  X,
} from "lucide-react";

import { useToast } from "../shared/ToastViewport";
import { useOperationStatus } from "../shared/OperationStatusCenter";
import { useI18n } from "../../i18n/I18nProvider";
import { galleryApi } from "../../services/galleryApi";
import type { LibraryInfo } from "../../types/universal-gallery";
import {
  cleanAndDedupePrompt,
  convertPromptWeights,
  extractArtistTags,
  splitPromptTags,
  type PromptWeightTarget,
} from "./promptToolsModel";
import "../../styles/workbench.css";

interface WorkbenchWorkspaceProps {
  libraries: LibraryInfo[];
  activeLibraryName: string | null;
  onLibrarySelect: (name: string) => Promise<void>;
}

type WorkbenchTool = "artist" | "prompt_tools" | "inspiration";
type GeneratorMode = "pure" | "standard" | "creative" | "nai";
type FilterMode = "none" | "gt" | "lt";
type BracketStyle = "paren" | "curly" | "square";
type FormatToolMode = "anima" | "custom";
type InspirationSort = "recommendation" | "frequency" | "name";
type InspirationType = "all" | "moodboard" | "portfolio" | "illustration" | "product" | "ai";

const LS_KEY = "ue-artist-generator-v2";
const RECIPES_LS_KEY = "ue-workbench-recipes-v1";
const CUSTOM_SITES_LS_KEY = "ue-workbench-custom-sites-v1";

interface ArtistCandidate {
  name: string;
  other_names?: string[] | string;
  post_count?: number;
}

interface SavedStyleRecipe {
  id: string;
  name: string;
  prompt: string;
  artists: string[];
  createdAt: number;
}

interface InspirationSite {
  id: string;
  title: string;
  url: string;
  type: Exclude<InspirationType, "all">;
  frequency: number;
  recommendation: number;
  regionKey: string;
  descriptionKey: string;
  bestForKey: string;
  isCustom?: boolean;
}

const builtInInspirationSites: InspirationSite[] = [
  {
    id: "pinterest",
    title: "Pinterest",
    url: "https://www.pinterest.com/",
    type: "moodboard",
    frequency: 96,
    recommendation: 95,
    regionKey: "inspirationRegionGlobal",
    descriptionKey: "inspirationPinterestDesc",
    bestForKey: "inspirationPinterestBest",
  },
  {
    id: "huaban",
    title: "Huaban",
    url: "https://huaban.com/",
    type: "moodboard",
    frequency: 88,
    recommendation: 90,
    regionKey: "inspirationRegionChina",
    descriptionKey: "inspirationHuabanDesc",
    bestForKey: "inspirationHuabanBest",
  },
  {
    id: "behance",
    title: "Behance",
    url: "https://www.behance.net/",
    type: "portfolio",
    frequency: 84,
    recommendation: 92,
    regionKey: "inspirationRegionGlobal",
    descriptionKey: "inspirationBehanceDesc",
    bestForKey: "inspirationBehanceBest",
  },
  {
    id: "artstation",
    title: "ArtStation",
    url: "https://www.artstation.com/",
    type: "illustration",
    frequency: 82,
    recommendation: 91,
    regionKey: "inspirationRegionGlobal",
    descriptionKey: "inspirationArtStationDesc",
    bestForKey: "inspirationArtStationBest",
  },
  {
    id: "dribbble",
    title: "Dribbble",
    url: "https://dribbble.com/",
    type: "product",
    frequency: 78,
    recommendation: 86,
    regionKey: "inspirationRegionGlobal",
    descriptionKey: "inspirationDribbbleDesc",
    bestForKey: "inspirationDribbbleBest",
  },
  {
    id: "cosmos",
    title: "Cosmos",
    url: "https://www.cosmos.so/",
    type: "moodboard",
    frequency: 68,
    recommendation: 84,
    regionKey: "inspirationRegionGlobal",
    descriptionKey: "inspirationCosmosDesc",
    bestForKey: "inspirationCosmosBest",
  },
  {
    id: "arena",
    title: "Are.na",
    url: "https://www.are.na/",
    type: "moodboard",
    frequency: 61,
    recommendation: 80,
    regionKey: "inspirationRegionGlobal",
    descriptionKey: "inspirationArenaDesc",
    bestForKey: "inspirationArenaBest",
  },
  {
    id: "designspiration",
    title: "Designspiration",
    url: "https://www.designspiration.com/",
    type: "moodboard",
    frequency: 59,
    recommendation: 78,
    regionKey: "inspirationRegionGlobal",
    descriptionKey: "inspirationDesignspirationDesc",
    bestForKey: "inspirationDesignspirationBest",
  },
  {
    id: "lapa",
    title: "Lapa Ninja",
    url: "https://www.lapa.ninja/",
    type: "product",
    frequency: 54,
    recommendation: 76,
    regionKey: "inspirationRegionGlobal",
    descriptionKey: "inspirationLapaDesc",
    bestForKey: "inspirationLapaBest",
  },
  {
    id: "lexica",
    title: "Lexica",
    url: "https://lexica.art/",
    type: "ai",
    frequency: 64,
    recommendation: 74,
    regionKey: "inspirationRegionGlobal",
    descriptionKey: "inspirationLexicaDesc",
    bestForKey: "inspirationLexicaBest",
  },
];

const stripOuterWrappers = (value: string) => {
  const pairs: Record<string, string> = {
    "[": "]",
    "(": ")",
    "{": "}",
  };

  let current = value.trim();
  while (current.length > 1) {
    const opening = current[0];
    const closing = current[current.length - 1];
    if (pairs[opening] !== closing) {
      break;
    }
    current = current.slice(1, -1).trim();
  }
  return current;
};

const cleanArtistTag = (tag: string) =>
  stripOuterWrappers(tag)
    .replace(/^\d+(\.\d+)?::/, "")
    .replace(/::$/, "")
    .replace(/:\d+(\.\d+)?$/, "")
    .replace(/^artist:/i, "")
    .replace(/^by\s+/i, "")
    .trim();

const normalizeArtistWords = (value: string) => value.replace(/_/g, " ").replace(/\s+/g, " ").trim();

const normalizeAnimaTag = (tag: string) => {
  const trimmed = cleanArtistTag(tag).replace(/^@+/, "");
  const bracketMatch = trimmed.match(/^(.+?)_\((.+)\)$/) ?? trimmed.match(/^(.+?)\((.+)\)$/);
  if (bracketMatch) {
    const outer = normalizeArtistWords(bracketMatch[1].replace(/_+$/g, "").trim());
    const inner = normalizeArtistWords(bracketMatch[2].trim());
    return `@${outer} \\(${inner}\\)`;
  }

  return `@${normalizeArtistWords(trimmed)}`;
};

const readStoredJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

export const WorkbenchWorkspace = ({
  libraries,
  activeLibraryName,
  onLibrarySelect,
}: WorkbenchWorkspaceProps) => {
  const { t } = useI18n();
  const { pushToast } = useToast();
  const { runOperation } = useOperationStatus();

  const [activeTool, setActiveTool] = useState<WorkbenchTool>("artist");
  const [selectedLibrary, setSelectedLibrary] = useState<string>("");
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<GeneratorMode>("standard");
  const [artistCount, setArtistCount] = useState(3);
  const [finalResult, setFinalResult] = useState("");
  const [preselectedNames, setPreselectedNames] = useState<string[]>([]);

  const [postCountFilterMode, setPostCountFilterMode] = useState<FilterMode>("none");
  const [postCountThreshold, setPostCountThreshold] = useState(0);
  const [creativeBracketStyle, setCreativeBracketStyle] = useState<BracketStyle>("paren");
  const [creativeNestLevels, setCreativeNestLevels] = useState(0);
  const [standardWeightMin, setStandardWeightMin] = useState(0.5);
  const [standardWeightMax, setStandardWeightMax] = useState(1.5);
  const [naiWeightMin, setNaiWeightMin] = useState(0.5);
  const [naiWeightMax, setNaiWeightMax] = useState(1.5);
  const [enableCustomFormat, setEnableCustomFormat] = useState(false);
  const [customFormatString, setCustomFormatString] = useState("artist:{name}");
  const [formatToolMode, setFormatToolMode] = useState<FormatToolMode>("anima");
  const [customFormatToolString, setCustomFormatToolString] = useState("@{tag},");
  const [formattedOutput, setFormattedOutput] = useState("");
  const [previewCandidates, setPreviewCandidates] = useState<ArtistCandidate[]>([]);
  const [previewTotal, setPreviewTotal] = useState(0);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);

  // Stage 4: Saved style recipes
  const [savedRecipes, setSavedRecipes] = useState<SavedStyleRecipe[]>(() => {
    const loaded = readStoredJson<unknown[]>(RECIPES_LS_KEY, []);
    return Array.isArray(loaded)
      ? loaded.filter((item): item is SavedStyleRecipe =>
          Boolean(item && typeof item === "object" && "id" in item && "prompt" in item),
        )
      : [];
  });
  const [recipeNameInput, setRecipeNameInput] = useState("");

  // Stage 4: Prompt cleaner & converter
  const [promptInput, setPromptInput] = useState("");
  const [promptOutput, setPromptOutput] = useState("");
  const [promptStatusNote, setPromptStatusNote] = useState("");

  // Stage 4: Inspiration Hub + custom sites
  const [customSites, setCustomSites] = useState<InspirationSite[]>(() => {
    const loaded = readStoredJson<unknown[]>(CUSTOM_SITES_LS_KEY, []);
    return Array.isArray(loaded)
      ? loaded.filter((item): item is InspirationSite =>
          Boolean(item && typeof item === "object" && "id" in item && "url" in item),
        )
      : [];
  });
  const [showAddSiteForm, setShowAddSiteForm] = useState(false);
  const [customSiteName, setCustomSiteName] = useState("");
  const [customSiteUrl, setCustomSiteUrl] = useState("");

  const [inspirationQuery, setInspirationQuery] = useState("");
  const [inspirationSort, setInspirationSort] = useState<InspirationSort>("recommendation");
  const [inspirationType, setInspirationType] = useState<InspirationType>("all");
  const [selectedInspirationId, setSelectedInspirationId] = useState("pinterest");

  const allInspirationSites = useMemo(
    () => [...customSites, ...builtInInspirationSites],
    [customSites],
  );

  const preferredLibrary = useMemo(() => {
    return (
      libraries.find((library) => library.filename.toLowerCase().includes("artists"))?.filename ??
      libraries[0]?.filename ??
      ""
    );
  }, [libraries]);

  const selectedInspiration = useMemo(
    () => allInspirationSites.find((site) => site.id === selectedInspirationId) ?? allInspirationSites[0],
    [allInspirationSites, selectedInspirationId],
  );

  const resultTokenCount = useMemo(
    () => finalResult.split(",").map((part) => part.trim()).filter(Boolean).length,
    [finalResult],
  );
  const formattedTokenCount = useMemo(
    () => formattedOutput.split(",").map((part) => part.trim()).filter(Boolean).length,
    [formattedOutput],
  );
  const promptInputTagCount = useMemo(() => splitPromptTags(promptInput).length, [promptInput]);
  const detectedArtists = useMemo(() => extractArtistTags(promptInput), [promptInput]);

  const filteredInspirationSites = useMemo(() => {
    const normalizedQuery = inspirationQuery.trim().toLowerCase();
    const filtered = allInspirationSites.filter((site) => {
      const matchesType = inspirationType === "all" || site.type === inspirationType;
      const searchableText = [
        site.title,
        site.isCustom ? site.url : t(site.descriptionKey),
        site.isCustom ? "" : t(site.bestForKey),
        t(site.regionKey),
        t(`inspirationType_${site.type}`),
      ].join(" ").toLowerCase();
      return matchesType && (!normalizedQuery || searchableText.includes(normalizedQuery));
    });

    return filtered.sort((left, right) => {
      if (left.isCustom !== right.isCustom) return left.isCustom ? -1 : 1;
      if (inspirationSort === "frequency") {
        return right.frequency - left.frequency;
      }
      if (inspirationSort === "name") {
        return left.title.localeCompare(right.title);
      }
      return right.recommendation - left.recommendation;
    });
  }, [allInspirationSites, inspirationQuery, inspirationSort, inspirationType, t]);

  useEffect(() => {
    if (!filteredInspirationSites.length) {
      return;
    }
    if (!filteredInspirationSites.some((site) => site.id === selectedInspirationId)) {
      setSelectedInspirationId(filteredInspirationSites[0].id);
    }
  }, [filteredInspirationSites, selectedInspirationId]);

  useEffect(() => {
    if (!selectedLibrary && preferredLibrary) {
      setSelectedLibrary(preferredLibrary);
    }
  }, [preferredLibrary, selectedLibrary]);

  useEffect(() => {
    if (selectedLibrary && selectedLibrary !== activeLibraryName) {
      void onLibrarySelect(selectedLibrary);
    }
  }, [selectedLibrary, activeLibraryName, onLibrarySelect]);

  useEffect(() => {
    const stored = readStoredJson<Record<string, unknown> | null>(LS_KEY, null);
    if (!stored) return;
    if (typeof stored.mode === "string") setMode(stored.mode as GeneratorMode);
    if (typeof stored.artistCount === "number") setArtistCount(stored.artistCount);
    if (typeof stored.postCountFilterMode === "string") setPostCountFilterMode(stored.postCountFilterMode as FilterMode);
    if (typeof stored.postCountThreshold === "number") setPostCountThreshold(stored.postCountThreshold);
    if (typeof stored.creativeBracketStyle === "string") setCreativeBracketStyle(stored.creativeBracketStyle as BracketStyle);
    if (typeof stored.creativeNestLevels === "number") setCreativeNestLevels(stored.creativeNestLevels);
    if (typeof stored.standardWeightMin === "number") setStandardWeightMin(stored.standardWeightMin);
    if (typeof stored.standardWeightMax === "number") setStandardWeightMax(stored.standardWeightMax);
    if (typeof stored.naiWeightMin === "number") setNaiWeightMin(stored.naiWeightMin);
    if (typeof stored.naiWeightMax === "number") setNaiWeightMax(stored.naiWeightMax);
    if (typeof stored.enableCustomFormat === "boolean") setEnableCustomFormat(stored.enableCustomFormat);
    if (typeof stored.customFormatString === "string") setCustomFormatString(stored.customFormatString);
    if (typeof stored.formatToolMode === "string") setFormatToolMode(stored.formatToolMode as FormatToolMode);
    if (typeof stored.customFormatToolString === "string") setCustomFormatToolString(stored.customFormatToolString);
    if (Array.isArray(stored.preselectedNames)) {
      setPreselectedNames(stored.preselectedNames.filter((item): item is string => typeof item === "string"));
    }
    if (typeof stored.finalResult === "string") setFinalResult(stored.finalResult);
    if (typeof stored.formattedOutput === "string") setFormattedOutput(stored.formattedOutput);
    if (typeof stored.activeTool === "string") setActiveTool(stored.activeTool as WorkbenchTool);
    if (typeof stored.inspirationSort === "string") setInspirationSort(stored.inspirationSort as InspirationSort);
    if (typeof stored.inspirationType === "string") setInspirationType(stored.inspirationType as InspirationType);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(LS_KEY, JSON.stringify({
        mode,
        artistCount,
        postCountFilterMode,
        postCountThreshold,
        creativeBracketStyle,
        creativeNestLevels,
        standardWeightMin,
        standardWeightMax,
        naiWeightMin,
        naiWeightMax,
        enableCustomFormat,
        customFormatString,
        formatToolMode,
        customFormatToolString,
        preselectedNames,
        finalResult,
        formattedOutput,
        activeTool,
        inspirationSort,
        inspirationType,
      }));
    } catch {
      // ignore persistence issues
    }
  }, [
    mode,
    artistCount,
    postCountFilterMode,
    postCountThreshold,
    creativeBracketStyle,
    creativeNestLevels,
    standardWeightMin,
    standardWeightMax,
    naiWeightMin,
    naiWeightMax,
    enableCustomFormat,
    customFormatString,
    formatToolMode,
    customFormatToolString,
    preselectedNames,
    finalResult,
    formattedOutput,
    activeTool,
    inspirationSort,
    inspirationType,
  ]);

  useEffect(() => {
    try {
      window.localStorage.setItem(RECIPES_LS_KEY, JSON.stringify(savedRecipes.slice(0, 30)));
    } catch {
      // ignore persistence issues
    }
  }, [savedRecipes]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CUSTOM_SITES_LS_KEY, JSON.stringify(customSites));
    } catch {
      // ignore persistence issues
    }
  }, [customSites]);

  const applyGeneratorPreset = (preset: "anima" | "comfy" | "nai" | "pure") => {
    if (preset === "anima") {
      setMode("pure");
      setEnableCustomFormat(true);
      setCustomFormatString("@{name}");
      setFormatToolMode("anima");
    } else if (preset === "comfy") {
      setMode("standard");
      setEnableCustomFormat(false);
      setFormatToolMode("custom");
    } else if (preset === "nai") {
      setMode("nai");
      setEnableCustomFormat(false);
      setFormatToolMode("custom");
    } else {
      setMode("pure");
      setEnableCustomFormat(false);
    }
  };

  const applyFormatTool = () => {
    if (!finalResult.trim()) {
      pushToast(t("artistNoLibraries"), "error");
      return;
    }

    const parts = finalResult
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);

    if (formatToolMode === "anima") {
      const result = parts.map((tag) => normalizeAnimaTag(tag)).join(", ");
      setFormattedOutput(result);
      pushToast(t("workbenchFormatApplied"), "success");
      return;
    }

    const template = customFormatToolString || "{tag}";
    const result = parts
      .map((tag) => template.replace(/{tag}/g, cleanArtistTag(tag)).replace(/{anima}/g, normalizeAnimaTag(tag)))
      .join(", ");
    setFormattedOutput(result);
    pushToast(t("workbenchFormatApplied"), "success");
  };

  useEffect(() => {
    if (!selectedLibrary) {
      setPreviewCandidates([]);
      setPreviewTotal(0);
      return;
    }

    let cancelled = false;
    setIsLoadingPreview(true);

    void galleryApi
      .searchLibraryArtists(selectedLibrary, query, postCountFilterMode, postCountThreshold, 12)
      .then((response) => {
        if (cancelled) return;
        setPreviewCandidates((response.data ?? []) as ArtistCandidate[]);
        setPreviewTotal(response.total ?? 0);
      })
      .catch(() => {
        if (cancelled) return;
        setPreviewCandidates([]);
        setPreviewTotal(0);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingPreview(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedLibrary, query, postCountFilterMode, postCountThreshold]);

  const handleGenerate = async () => {
    if (!selectedLibrary) {
      pushToast(t("artistNoLibraries"), "error");
      return;
    }

    try {
      const response = await runOperation(() => galleryApi.generateArtistString({
        name: selectedLibrary,
        query,
        count: artistCount,
        mode,
        preselected_names: preselectedNames,
        filter_mode: postCountFilterMode,
        post_threshold: postCountThreshold,
        creative_bracket_style: creativeBracketStyle,
        creative_nest_levels: creativeNestLevels,
        standard_weight_min: standardWeightMin,
        standard_weight_max: standardWeightMax,
        nai_weight_min: naiWeightMin,
        nai_weight_max: naiWeightMax,
        enable_custom_format: enableCustomFormat,
        custom_format_string: customFormatString,
      }), {
        pending: t("operationGenerateArtists"),
        success: t("workbenchGenerateSuccess"),
        error: (error) => (error instanceof Error ? error.message : t("artistNoLibraries")),
      });

      setFinalResult(response.formatted);
      if (response.names.length < artistCount) {
        pushToast(`${t("artistGenerate")} ${response.names.length}/${artistCount}`, "info");
      }
    } catch {
      // Status center already surfaces the failure.
    }
  };

  const handleCopy = async (value = finalResult) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      pushToast(t("artistCopyResult"), "success");
    } catch {
      pushToast(t("workbenchCopyError"), "error");
    }
  };

  const handleSaveRecipe = () => {
    const prompt = (formattedOutput.trim() || finalResult.trim());
    if (!prompt) return;
    const defaultName =
      preselectedNames.slice(0, 2).join(" · ") ||
      splitPromptTags(prompt).slice(0, 2).join(", ").slice(0, 32) ||
      "Recipe";
    const name = recipeNameInput.trim() || defaultName;
    const entry: SavedStyleRecipe = {
      id: `recipe-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      prompt,
      artists: [...preselectedNames],
      createdAt: Date.now(),
    };
    setSavedRecipes((current) => [entry, ...current].slice(0, 30));
    setRecipeNameInput("");
    pushToast(t("workbenchRecipeSaved"), "success");
  };

  const handleCleanPrompt = () => {
    const res = cleanAndDedupePrompt(promptInput);
    setPromptOutput(res.output);
    setPromptStatusNote(t("workbenchPromptCleaned", { shown: res.beforeCount, total: res.afterCount, removed: res.removedCount }));
  };

  const handleConvertWeights = (target: PromptWeightTarget) => {
    const converted = convertPromptWeights(promptInput, target);
    setPromptOutput(converted);
    setPromptStatusNote("");
  };

  const handleSendArtistsToQueue = () => {
    if (!detectedArtists.length) return;
    const existingLower = new Set(preselectedNames.map((n) => n.toLowerCase()));
    const incoming = detectedArtists.filter((name) => !existingLower.has(name.toLowerCase()));
    const merged = [...preselectedNames, ...incoming].slice(0, 20);
    const addedCount = merged.length - preselectedNames.length;
    setPreselectedNames(merged);
    pushToast(t("workbenchPromptSentArtists", { added: addedCount }), "success");
  };

  const handleAddCustomSite = () => {
    const cleanUrl = customSiteUrl.trim();
    if (!/^https?:\/\/.+/i.test(cleanUrl)) {
      pushToast(t("inspirationInvalidUrl"), "error");
      return;
    }
    const cleanName = customSiteName.trim() || cleanUrl.replace(/^https?:\/\//i, "").split("/")[0];
    const id = `custom-${Date.now()}`;
    const newSite: InspirationSite = {
      id,
      title: cleanName,
      url: cleanUrl,
      type: "moodboard",
      frequency: 75,
      recommendation: 85,
      regionKey: "inspirationRegionGlobal",
      descriptionKey: "inspirationCustomBadge",
      bestForKey: "inspirationCustomBadge",
      isCustom: true,
    };
    setCustomSites((current) => [newSite, ...current]);
    setSelectedInspirationId(id);
    setCustomSiteName("");
    setCustomSiteUrl("");
    setShowAddSiteForm(false);
  };

  return (
    <section className="ue-workspace ue-workspace--workbench ue-animate-in" data-tour-id="workbench-workspace">
      <div className="ue-pane-header ue-pane-header--compact ue-workbench-hero">
        <div className="ue-pane-copy">
          <p className="ue-pane-kicker">{t("workbenchTitle")}</p>
          <h2>{t("workbenchAppTitle")}</h2>
          <p>{t("workbenchAppSubtitle")}</p>
        </div>
      </div>

      <div className="ue-workbench-app-shell">
        <aside className="ue-workbench-rail" aria-label={t("workbenchToolShelf")}>
          <button
            type="button"
            className={`ue-workbench-tool-tab ${activeTool === "artist" ? "is-active" : ""}`}
            aria-pressed={activeTool === "artist"}
            onClick={() => setActiveTool("artist")}
          >
            <Wand2 size={17} />
            <span>{t("toolArtistGenerator")}</span>
          </button>
          <button
            type="button"
            className={`ue-workbench-tool-tab ${activeTool === "prompt_tools" ? "is-active" : ""}`}
            aria-pressed={activeTool === "prompt_tools"}
            onClick={() => setActiveTool("prompt_tools")}
          >
            <Sparkles size={17} />
            <span>{t("toolPromptTools")}</span>
          </button>
          <button
            type="button"
            className={`ue-workbench-tool-tab ${activeTool === "inspiration" ? "is-active" : ""}`}
            aria-pressed={activeTool === "inspiration"}
            onClick={() => setActiveTool("inspiration")}
          >
            <Images size={17} />
            <span>{t("toolInspirationHub")}</span>
          </button>
        </aside>

        <div className="ue-workbench-stage">
          {activeTool === "artist" ? (
            <div className="ue-workbench-grid ue-workbench-grid--expanded">
              <article className="ue-tool-panel ue-tool-panel--generator" data-tour-id="workbench-generator">
                <div className="ue-tool-panel-head ue-tool-panel-head--split">
                  <div>
                    <div className="ue-section-kicker">
                      <Sparkles size={14} />
                      <span>{t("toolArtistGenerator")}</span>
                    </div>
                    <p>{t("toolArtistGeneratorDesc")}</p>
                  </div>
                  <div className="ue-workbench-mini-metrics" aria-label={t("workbenchGeneratorMetrics")}>
                    <span>
                      <strong>{artistCount}</strong>
                      {t("artistCount")}
                    </span>
                    <span>
                      <strong>{resultTokenCount}</strong>
                      {t("workbenchResultTokens")}
                    </span>
                  </div>
                </div>

                <div className="ue-tool-form">
                  <div className="ue-workbench-presets-bar">
                    <span className="ue-workbench-presets-label">{t("workbenchQuickPresets")}</span>
                    <div className="ue-workbench-presets-row">
                      <button
                        type="button"
                        className={`ue-preset-chip ${mode === "pure" && enableCustomFormat && customFormatString === "@{name}" ? "is-active" : ""}`}
                        onClick={() => applyGeneratorPreset("anima")}
                      >
                        {t("workbenchPresetAnima")}
                      </button>
                      <button
                        type="button"
                        className={`ue-preset-chip ${mode === "standard" && !enableCustomFormat ? "is-active" : ""}`}
                        onClick={() => applyGeneratorPreset("comfy")}
                      >
                        {t("workbenchPresetComfy")}
                      </button>
                      <button
                        type="button"
                        className={`ue-preset-chip ${mode === "nai" && !enableCustomFormat ? "is-active" : ""}`}
                        onClick={() => applyGeneratorPreset("nai")}
                      >
                        {t("workbenchPresetNai")}
                      </button>
                      <button
                        type="button"
                        className={`ue-preset-chip ${mode === "pure" && !enableCustomFormat ? "is-active" : ""}`}
                        onClick={() => applyGeneratorPreset("pure")}
                      >
                        {t("workbenchPresetPure")}
                      </button>
                    </div>
                  </div>

                  <div className="ue-tool-subsection">
                    <strong>{t("workbenchRecipeSection")}</strong>
                  </div>
                  <div className="ue-tool-grid ue-tool-grid--wide ue-tool-grid--recipe">
                    <label>
                      <span>{t("artistLibrarySource")}</span>
                      <select value={selectedLibrary} onChange={(event) => setSelectedLibrary(event.target.value)}>
                        {libraries.map((library) => (
                          <option key={library.filename} value={library.filename}>
                            {library.filename}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span>{t("artistCount")}</span>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={artistCount}
                        onChange={(event) => setArtistCount(Number(event.target.value) || 1)}
                      />
                    </label>
                    <label>
                      <span>{t("workbenchMode")}</span>
                      <select value={mode} onChange={(event) => setMode(event.target.value as GeneratorMode)}>
                        <option value="pure">{t("workbenchModePure")}</option>
                        <option value="standard">{t("workbenchModeStandard")}</option>
                        <option value="creative">{t("workbenchModeCreative")}</option>
                        <option value="nai">{t("workbenchModeNai")}</option>
                      </select>
                    </label>
                  </div>

                  <details className="ue-qol-disclosure ue-generator-options">
                    <summary>{t("workbenchAdvancedRecipe")}<span className="ue-qol-note"> · {t("workbenchPostFilter")}: {postCountFilterMode === "none" ? t("workbenchFilterNone") : `${postCountFilterMode === "gt" ? ">" : "<"} ${postCountThreshold}`}
                      {mode === "standard" ? ` · ${t("workbenchWeightMin")}/${t("workbenchWeightMax")}: ${standardWeightMin}–${standardWeightMax}` : mode === "nai" ? ` · ${t("workbenchWeightMin")}/${t("workbenchWeightMax")}: ${naiWeightMin}–${naiWeightMax}` : mode === "creative" ? ` · ${t("workbenchBracketStyle")}: ${creativeBracketStyle} · ${t("workbenchNestLevels")}: ${creativeNestLevels}` : ""}
                      {enableCustomFormat ? ` · ${t("workbenchCustomFormat")}: ${t("commonEnabled")}` : ""}</span></summary>
                    <div className="ue-generator-options-body">
                      <div className="ue-tool-grid ue-tool-grid--wide">
                        <label>
                          <span>{t("workbenchPostFilter")}</span>
                          <select value={postCountFilterMode} onChange={(event) => setPostCountFilterMode(event.target.value as FilterMode)}>
                            <option value="none">{t("workbenchFilterNone")}</option>
                            <option value="gt">{t("workbenchFilterGreater")}</option>
                            <option value="lt">{t("workbenchFilterLess")}</option>
                          </select>
                        </label>
                        <label>
                          <span>{t("workbenchPostThreshold")}</span>
                          <input
                            type="number"
                            min={0}
                            value={postCountThreshold}
                            onChange={(event) => setPostCountThreshold(Number(event.target.value) || 0)}
                          />
                        </label>
                        <label className="ue-toggle-field">
                          <span>{t("workbenchCustomFormat")}</span>
                          <button
                            className={`ue-chip-toggle ue-chip-toggle--icon ${enableCustomFormat ? "active" : ""}`}
                            onClick={() => setEnableCustomFormat((current) => !current)}
                            type="button"
                            aria-label={t("workbenchCustomFormat")}
                            title={enableCustomFormat ? t("commonEnabled") : t("commonDisabled")}
                          >
                            {enableCustomFormat ? <ToggleRight size={15} /> : <ToggleLeft size={15} />}
                          </button>
                        </label>
                      </div>

                      {mode === "standard" ? (
                        <div className="ue-tool-grid ue-tool-grid--wide">
                          <label>
                            <span>{t("workbenchWeightMin")}</span>
                            <input type="number" min={0} max={2} step={0.1} value={standardWeightMin} onChange={(event) => setStandardWeightMin(Number(event.target.value) || 0)} />
                          </label>
                          <label>
                            <span>{t("workbenchWeightMax")}</span>
                            <input type="number" min={0} max={2} step={0.1} value={standardWeightMax} onChange={(event) => setStandardWeightMax(Number(event.target.value) || 0)} />
                          </label>
                        </div>
                      ) : null}

                      {mode === "nai" ? (
                        <div className="ue-tool-grid ue-tool-grid--wide">
                          <label>
                            <span>{t("workbenchWeightMin")}</span>
                            <input type="number" min={0} max={2} step={0.1} value={naiWeightMin} onChange={(event) => setNaiWeightMin(Number(event.target.value) || 0)} />
                          </label>
                          <label>
                            <span>{t("workbenchWeightMax")}</span>
                            <input type="number" min={0} max={2} step={0.1} value={naiWeightMax} onChange={(event) => setNaiWeightMax(Number(event.target.value) || 0)} />
                          </label>
                        </div>
                      ) : null}

                      {mode === "creative" ? (
                        <div className="ue-tool-grid ue-tool-grid--wide">
                          <label>
                            <span>{t("workbenchBracketStyle")}</span>
                            <select value={creativeBracketStyle} onChange={(event) => setCreativeBracketStyle(event.target.value as BracketStyle)}>
                              <option value="paren">( )</option>
                              <option value="curly">{"{ }"}</option>
                              <option value="square">[ ]</option>
                            </select>
                          </label>
                          <label>
                            <span>{t("workbenchNestLevels")}</span>
                            <input type="number" min={0} max={5} value={creativeNestLevels} onChange={(event) => setCreativeNestLevels(Number(event.target.value) || 0)} />
                          </label>
                        </div>
                      ) : null}

                      {enableCustomFormat ? (
                        <label>
                          <span>{t("workbenchFormatString")}</span>
                          <input value={customFormatString} onChange={(event) => setCustomFormatString(event.target.value)} />
                        </label>
                      ) : null}
                    </div>
                  </details>

                  <div className="ue-tool-subsection">
                    <strong>{t("workbenchOutputSection")}</strong>
                  </div>
                  <div className="ue-tool-actions">
                    <button
                      type="button"
                      className="ue-icon-action ue-icon-action--filled"
                      onClick={() => void handleGenerate()}
                      aria-label={t("artistGenerate")}
                      title={t("artistGenerate")}
                    >
                      <Wand2 size={15} /><span>{t("artistGenerate")}</span>
                    </button>
                    <button
                      type="button"
                      className="ue-icon-action"
                      onClick={() => void handleCopy()}
                      disabled={!finalResult}
                      aria-label={t("artistCopyResult")}
                      title={t("artistCopyResult")}
                    >
                      <Copy size={15} /><span>{t("artistCopyResult")}</span>
                    </button>
                  </div>

                  <label>
                    <span>{t("artistResult")}</span>
                    <textarea
                      className="ue-tool-result"
                      value={finalResult}
                      onChange={(event) => setFinalResult(event.target.value)}
                    />
                  </label>

                  <div className="ue-workbench-recipe-savebar">
                    <input
                      value={recipeNameInput}
                      onChange={(event) => setRecipeNameInput(event.target.value)}
                      placeholder={t("workbenchRecipeNamePlaceholder")}
                    />
                    <button
                      type="button"
                      className="ue-secondary-action"
                      disabled={!finalResult.trim() && !formattedOutput.trim()}
                      onClick={handleSaveRecipe}
                    >
                      <Bookmark size={14} />
                      <span>{t("workbenchRecipeSave")}</span>
                    </button>
                  </div>

                  <details className="ue-qol-disclosure"><summary>{t("qolFormatDetails")} · {t("workbenchFormatTool")}: {t(formatToolMode === "anima" ? "workbenchFormatToolAnima" : "workbenchFormatToolCustom")} · {t("workbenchCustomFormat")}: {t(enableCustomFormat ? "commonEnabled" : "commonDisabled")}</summary>
                    <div className="ue-tool-subsection">
                      <strong>{t("workbenchFormatSection")}</strong>
                    </div>
                    <div className="ue-tool-grid ue-tool-grid--wide">
                      <label>
                        <span>{t("workbenchFormatTool")}</span>
                        <select value={formatToolMode} onChange={(event) => setFormatToolMode(event.target.value as FormatToolMode)}>
                          <option value="anima">{t("workbenchFormatToolAnima")}</option>
                          <option value="custom">{t("workbenchFormatToolCustom")}</option>
                        </select>
                      </label>
                      {formatToolMode === "custom" ? (
                        <label>
                          <span>{t("workbenchFormatToolTemplate")}</span>
                          <input value={customFormatToolString} onChange={(event) => setCustomFormatToolString(event.target.value)} />
                        </label>
                      ) : (
                        <div className="ue-tool-helper ue-tool-helper--inline">{t("workbenchFormatToolAnimaHint")}</div>
                      )}
                    </div>

                    <div className="ue-tool-actions">
                      <button
                        type="button"
                        className="ue-icon-action ue-icon-action--accent"
                        onClick={applyFormatTool}
                        disabled={!finalResult}
                        aria-label={t("workbenchFormatToolApply")}
                        title={t("workbenchFormatToolApply")}
                      >
                        <Sparkles size={14} />
                      </button>
                      <button
                        type="button"
                        className="ue-icon-action"
                        onClick={() => void handleCopy(formattedOutput)}
                        disabled={!formattedOutput}
                        aria-label={t("artistCopyResult")}
                        title={t("artistCopyResult")}
                      >
                        <Copy size={14} /><span>{t("artistCopyResult")}</span>
                      </button>
                    </div>

                    <label>
                      <span>{t("workbenchFormatToolResult")}</span>
                      <textarea className="ue-tool-result" value={formattedOutput} readOnly />
                    </label>
                    {formattedOutput ? (
                      <div className="ue-workbench-result-meta">
                        <Sparkles size={13} />
                        <span>{t("workbenchFormattedTokens", { count: formattedTokenCount })}</span>
                      </div>
                    ) : null}
                  </details>
                </div>
              </article>

              <div className="ue-workbench-stack">
                <article className="ue-tool-panel ue-tool-panel--summary ue-workbench-queue-card">
                  <div className="ue-tool-panel-head ue-tool-panel-head--split">
                    <div>
                      <div className="ue-section-kicker">
                        <Sparkles size={14} />
                        <span>{t("workbenchPreselected")}</span>
                      </div>
                    </div>
                    <span className="ue-workbench-count-pill">{preselectedNames.length}</span>
                  </div>
                  <div className="ue-generated-list">
                    {preselectedNames.length ? (
                      preselectedNames.map((name, index) => (
                        <div key={`${name}-${index}`} className="ue-generated-chip">
                          <span>{name}</span>
                          <button
                            type="button"
                            className="ue-chip-remove"
                            onClick={() => setPreselectedNames((current) => current.filter((_, currentIndex) => currentIndex !== index))}
                            aria-label={t("commonDelete")}
                            title={t("commonDelete")}
                          >
                            <X size={12} />
                          </button>
                        </div>
                      ))
                    ) : (
                      <p className="ue-tool-helper">{t("workbenchPreselectedEmpty")}</p>
                    )}
                  </div>
                </article>

                <article className="ue-tool-panel ue-tool-panel--summary">
                  <div className="ue-tool-panel-head ue-tool-panel-head--split">
                    <div>
                      <div className="ue-section-kicker">
                        <Bookmark size={14} />
                        <span>{t("workbenchRecipesTitle")}</span>
                      </div>
                    </div>
                    <span className="ue-workbench-count-pill">{savedRecipes.length}</span>
                  </div>
                  {savedRecipes.length ? (
                    <div className="ue-workbench-recipe-list">
                      {savedRecipes.map((recipe) => (
                        <div key={recipe.id} className="ue-workbench-recipe-row">
                          <div className="ue-workbench-recipe-copy">
                            <strong>{recipe.name}</strong>
                            <code title={recipe.prompt}>{recipe.prompt}</code>
                          </div>
                          <div className="ue-workbench-recipe-actions">
                            <button
                              type="button"
                              className="ue-secondary-action ue-workbench-recipe-btn"
                              onClick={() => {
                                setFinalResult(recipe.prompt);
                                if (recipe.artists.length) setPreselectedNames(recipe.artists);
                              }}
                            >
                              {t("workbenchRecipeLoad")}
                            </button>
                            <button
                              type="button"
                              className="ue-icon-action ue-icon-action--tiny"
                              aria-label={t("artistCopyResult")}
                              title={t("artistCopyResult")}
                              onClick={() => void handleCopy(recipe.prompt)}
                            >
                              <Copy size={12} />
                            </button>
                            <button
                              type="button"
                              className="ue-icon-action ue-icon-action--tiny"
                              aria-label={t("commonDelete")}
                              title={t("commonDelete")}
                              onClick={() => setSavedRecipes((current) => current.filter((item) => item.id !== recipe.id))}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="ue-tool-helper">{t("workbenchRecipeEmpty")}</p>
                  )}
                </article>

                <article className="ue-tool-panel ue-tool-panel--source">
                  <div className="ue-tool-panel-head ue-tool-panel-head--split">
                    <div>
                      <div className="ue-section-kicker">
                        <Search size={14} />
                        <span>{t("workbenchArtistPool")}</span>
                      </div>
                      <p>{t("workbenchArtistPoolHint")}</p>
                    </div>
                    <span className="ue-workbench-count-pill">{previewTotal}</span>
                  </div>

                  <div className="ue-tool-form">
                    <label>
                      <span>{t("workbenchSearchCandidatesPlaceholder")}</span>
                      <input value={query} onChange={(event) => setQuery(event.target.value)} />
                    </label>
                  </div>

                  <div className="ue-tool-helper">
                    {isLoadingPreview ? t("commonLoading") : `${previewTotal} ${t("commonEntries", { count: previewTotal })}`}
                  </div>

                  <div className="ue-preview-list">
                    {previewCandidates.map((candidate) => (
                      <article key={candidate.name} className="ue-preview-row">
                        <div className="ue-preview-row-main">
                          <strong>{candidate.name}</strong>
                          {Array.isArray(candidate.other_names) && candidate.other_names.length ? (
                            <span>{candidate.other_names.slice(0, 4).join(" · ")}</span>
                          ) : typeof candidate.other_names === "string" && candidate.other_names.trim() ? (
                            <span>{candidate.other_names}</span>
                          ) : null}
                        </div>
                        <div className="ue-preview-row-side">
                          <span>{candidate.post_count ?? 0}</span>
                          <button
                            type="button"
                            className="ue-icon-action ue-icon-action--tiny"
                            onClick={() => {
                              if (!preselectedNames.includes(candidate.name)) {
                                setPreselectedNames((current) => [...current, candidate.name].slice(0, 20));
                              }
                            }}
                            aria-label={t("workbenchAddCandidate", { name: candidate.name })}
                            title={t(preselectedNames.includes(candidate.name) ? "workbenchAlreadySelected" : preselectedNames.length >= 20 ? "workbenchSelectionLimit" : "workbenchAddPreselected")}
                            disabled={preselectedNames.includes(candidate.name) || preselectedNames.length >= 20}
                          >
                            <Plus size={13} /><span>{t(preselectedNames.includes(candidate.name) ? "workbenchAlreadySelected" : "workbenchAddPreselected")}</span>
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                </article>
              </div>
            </div>
          ) : activeTool === "prompt_tools" ? (
            <div className="ue-prompt-studio">
              <article className="ue-tool-panel">
                <div className="ue-tool-panel-head ue-tool-panel-head--split">
                  <div>
                    <div className="ue-section-kicker">
                      <Sparkles size={14} />
                      <span>{t("toolPromptTools")}</span>
                    </div>
                    <p>{t("toolPromptToolsDesc")}</p>
                  </div>
                  <span className="ue-workbench-count-pill">{promptInputTagCount}</span>
                </div>

                <div className="ue-tool-form">
                  <label>
                    <span>{t("workbenchPromptInput")}</span>
                    <textarea
                      className="ue-tool-result ue-prompt-studio-textarea"
                      value={promptInput}
                      onChange={(event) => setPromptInput(event.target.value)}
                      placeholder={t("workbenchPromptPlaceholder")}
                    />
                  </label>

                  <div className="ue-tool-actions">
                    <button type="button" className="ue-icon-action ue-icon-action--filled" disabled={!promptInput.trim()} onClick={handleCleanPrompt}>
                      <Sparkles size={14} /><span>{t("workbenchPromptDedupe")}</span>
                    </button>
                    <button type="button" className="ue-secondary-action" disabled={!promptInput.trim()} onClick={() => handleConvertWeights("comfy")}>
                      {t("workbenchPromptToComfy")}
                    </button>
                    <button type="button" className="ue-secondary-action" disabled={!promptInput.trim()} onClick={() => handleConvertWeights("nai")}>
                      {t("workbenchPromptToNai")}
                    </button>
                    <button type="button" className="ue-secondary-action" disabled={!promptInput.trim()} onClick={() => handleConvertWeights("plain")}>
                      {t("workbenchPromptStripWeights")}
                    </button>
                    <button type="button" className="ue-secondary-action" disabled={!promptInput.trim()} onClick={() => handleConvertWeights("anima")}>
                      {t("workbenchPromptToAnima")}
                    </button>
                  </div>

                  {promptStatusNote ? <p className="ue-tool-helper">{promptStatusNote}</p> : null}

                  <label>
                    <span>{t("workbenchPromptOutput")}</span>
                    <textarea
                      className="ue-tool-result ue-prompt-studio-textarea"
                      value={promptOutput}
                      onChange={(event) => setPromptOutput(event.target.value)}
                    />
                  </label>

                  <div className="ue-tool-actions">
                    <button
                      type="button"
                      className="ue-icon-action"
                      disabled={!promptOutput.trim()}
                      onClick={() => void handleCopy(promptOutput)}
                    >
                      <Copy size={14} /><span>{t("artistCopyResult")}</span>
                    </button>
                  </div>
                </div>
              </article>

              <article className="ue-tool-panel ue-tool-panel--summary">
                <div className="ue-tool-panel-head ue-tool-panel-head--split">
                  <div>
                    <div className="ue-section-kicker">
                      <Wand2 size={14} />
                      <span>{t("workbenchPromptDetectedArtists", { count: detectedArtists.length })}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="ue-secondary-action"
                    disabled={detectedArtists.length === 0}
                    onClick={handleSendArtistsToQueue}
                  >
                    <Plus size={14} /><span>{t("workbenchPromptSendArtists")}</span>
                  </button>
                </div>

                <div className="ue-generated-list">
                  {detectedArtists.length ? (
                    detectedArtists.map((artist) => (
                      <span key={artist} className="ue-generated-chip">
                        <span>{artist}</span>
                      </span>
                    ))
                  ) : (
                    <p className="ue-tool-helper">{t("workbenchPreselectedEmpty")}</p>
                  )}
                </div>
              </article>
            </div>
          ) : (
            <div className="ue-inspiration-workspace">
              <article className="ue-tool-panel ue-inspiration-hero">
                <div className="ue-tool-panel-head">
                  <div className="ue-section-kicker">
                    <Compass size={14} />
                    <span>{t("toolInspirationHub")}</span>
                  </div>
                  <h3>{t("inspirationHubTitle")}</h3>
                  <p>{t("inspirationHubDesc")}</p>
                </div>
                <div className="ue-inspiration-hero-metrics">
                  <div>
                    <Images size={15} />
                    <strong>{allInspirationSites.length}</strong>
                    <span>{t("inspirationMetricSites")}</span>
                  </div>
                  <div>
                    <Star size={15} />
                    <strong>{selectedInspiration.recommendation}</strong>
                    <span>{t("inspirationRecommendation")}</span>
                  </div>
                  <div>
                    <Gauge size={15} />
                    <strong>{selectedInspiration.frequency}</strong>
                    <span>{t("inspirationFrequency")}</span>
                  </div>
                </div>
              </article>

              <div className="ue-inspiration-controls">
                <label className="ue-inspiration-search">
                  <Search size={14} />
                  <input
                    value={inspirationQuery}
                    onChange={(event) => setInspirationQuery(event.target.value)}
                    placeholder={t("inspirationSearchPlaceholder")}
                  />
                </label>
                <label className="ue-inspiration-select">
                  <SlidersHorizontal size={14} />
                  <select value={inspirationSort} onChange={(event) => setInspirationSort(event.target.value as InspirationSort)}>
                    <option value="recommendation">{t("inspirationSortRecommendation")}</option>
                    <option value="frequency">{t("inspirationSortFrequency")}</option>
                    <option value="name">{t("inspirationSortName")}</option>
                  </select>
                </label>
                <label className="ue-inspiration-select">
                  <Globe2 size={14} />
                  <select value={inspirationType} onChange={(event) => setInspirationType(event.target.value as InspirationType)}>
                    <option value="all">{t("inspirationType_all")}</option>
                    <option value="moodboard">{t("inspirationType_moodboard")}</option>
                    <option value="portfolio">{t("inspirationType_portfolio")}</option>
                    <option value="illustration">{t("inspirationType_illustration")}</option>
                    <option value="product">{t("inspirationType_product")}</option>
                    <option value="ai">{t("inspirationType_ai")}</option>
                  </select>
                </label>
                <button
                  type="button"
                  className="ue-secondary-action"
                  onClick={() => setShowAddSiteForm((current) => !current)}
                >
                  <Plus size={14} /><span>{t("inspirationAddSite")}</span>
                </button>
              </div>

              {showAddSiteForm ? (
                <div className="ue-inspiration-add-form">
                  <input
                    value={customSiteName}
                    onChange={(event) => setCustomSiteName(event.target.value)}
                    placeholder={t("inspirationSiteNamePlaceholder")}
                  />
                  <input
                    value={customSiteUrl}
                    onChange={(event) => setCustomSiteUrl(event.target.value)}
                    placeholder={t("inspirationSiteUrlPlaceholder")}
                  />
                  <button type="button" className="ue-icon-action ue-icon-action--filled" onClick={handleAddCustomSite}>
                    {t("inspirationAddConfirm")}
                  </button>
                </div>
              ) : null}

              <div className="ue-inspiration-layout">
                <div className="ue-inspiration-list">
                  {filteredInspirationSites.map((site, index) => (
                    <div
                      key={site.id}
                      className={`ue-inspiration-card ${selectedInspirationId === site.id ? "is-active" : ""}`}
                    >
                      <button
                        type="button"
                        className="ue-inspiration-card-trigger"
                        onClick={() => setSelectedInspirationId(site.id)}
                      >
                        <span className="ue-inspiration-rank">{String(index + 1).padStart(2, "0")}</span>
                        <div className="ue-inspiration-card-main">
                          <div className="ue-inspiration-card-title">
                            <strong>{site.title}</strong>
                            <span>{site.isCustom ? t("inspirationCustomBadge") : t(`inspirationType_${site.type}`)}</span>
                          </div>
                          <p>{site.isCustom ? site.url : t(site.descriptionKey)}</p>
                          <div className="ue-inspiration-score-row">
                            <span>{t("inspirationRecommendation")}</span>
                            <i>
                              <b style={{ width: `${site.recommendation}%` }} />
                            </i>
                            <em>{site.recommendation}</em>
                          </div>
                          <div className="ue-inspiration-score-row">
                            <span>{t("inspirationFrequency")}</span>
                            <i>
                              <b style={{ width: `${site.frequency}%` }} />
                            </i>
                            <em>{site.frequency}</em>
                          </div>
                        </div>
                        <ArrowUpRight size={15} />
                      </button>
                      {site.isCustom ? (
                        <button
                          type="button"
                          className="ue-icon-action ue-icon-action--tiny ue-inspiration-remove-btn"
                          aria-label={t("inspirationRemoveSite")}
                          title={t("inspirationRemoveSite")}
                          onClick={() => setCustomSites((current) => current.filter((item) => item.id !== site.id))}
                        >
                          <Trash2 size={13} />
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>

                <aside className="ue-inspiration-detail">
                  <div className="ue-inspiration-detail-head">
                    <div>
                      <p className="ue-pane-kicker">{t(selectedInspiration.regionKey)}</p>
                      <h3>{selectedInspiration.title}</h3>
                    </div>
                    <a
                      className="ue-icon-action ue-icon-action--filled"
                      href={selectedInspiration.url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={t("inspirationOpenSite")}
                      title={t("inspirationOpenSite")}
                    >
                      <ExternalLink size={14} />
                    </a>
                  </div>
                  <p>{selectedInspiration.isCustom ? selectedInspiration.url : t(selectedInspiration.descriptionKey)}</p>
                  <div className="ue-inspiration-detail-tags">
                    <span>
                      <BookmarkPlus size={13} />
                      {t(selectedInspiration.bestForKey)}
                    </span>
                    <span>
                      <Link2 size={13} />
                      {selectedInspiration.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                    </span>
                  </div>
                  <div className="ue-inspiration-detail-grid">
                    <div>
                      <strong>{selectedInspiration.recommendation}</strong>
                      <span>{t("inspirationRecommendation")}</span>
                    </div>
                    <div>
                      <strong>{selectedInspiration.frequency}</strong>
                      <span>{t("inspirationFrequency")}</span>
                    </div>
                  </div>
                </aside>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
