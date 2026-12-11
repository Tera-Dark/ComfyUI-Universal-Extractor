import { useCallback } from "react";
import type { ConfirmOptions } from "../components/shared/ConfirmDialog";
import type { RunOperationOptions } from "../components/shared/OperationStatusCenter";
import { useI18n } from "../i18n/I18nProvider";
import { galleryApi } from "../services/galleryApi";
import type { ImageRecord, ImageRecipeLoraManager, ImageRecipeLoraManagerItem } from "../types/universal-gallery";
import {
  trySendLoraStackToExistingComfyPage,
  trySendWorkflowToExistingComfyPage,
  type LoraStackApplyMode,
  type LoraStackPayload,
  type WorkflowPayload,
} from "../utils/comfyBridgeChannel";

const PENDING_WORKFLOW_KEY = "universal-extractor:pending-workflow";

const clearPendingWorkflowPayload = () => {
  try {
    window.localStorage.removeItem(PENDING_WORKFLOW_KEY);
  } catch {
    // Best effort cleanup; a stale pending payload must not force a new page.
  }
};

const storeUndeliveredWorkflowPayload = (payload: WorkflowPayload) => {
  try {
    window.localStorage.setItem(PENDING_WORKFLOW_KEY, JSON.stringify(payload));
  } catch {
    clearPendingWorkflowPayload();
  }
};

interface UseComfyWorkflowBridgeOptions {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  choose: (options: ConfirmOptions & { alternativeLabel: string }) => Promise<"confirm" | "alternative" | "cancel">;
  runOperation: <T>(operation: () => Promise<T>, options: RunOperationOptions<T>) => Promise<T>;
}

export function useComfyWorkflowBridge({
  confirm,
  choose,
  runOperation,
}: UseComfyWorkflowBridgeOptions) {
  const { t } = useI18n();

  const handleOpenImageWorkflow = useCallback(async (image: { relative_path: string; original_url?: string; url?: string }) => {
    const approved = await confirm({
      title: t("modalOpenWorkflow"),
      message: t("workflowSendConfirm", { name: image.relative_path }),
      tone: "warning",
      confirmLabel: t("commonSend"),
      cancelLabel: t("libraryCancel"),
    });
    if (!approved) {
      return;
    }

    await runOperation(async () => {
      const metadata = await galleryApi.getImageMetadata(image.relative_path);
      const payload = {
        id: `wf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        workflow: metadata.workflow,
        prompt: metadata.metadata && typeof metadata.metadata === "object" ? (metadata.metadata as Record<string, unknown>).prompt ?? null : null,
        image: image.relative_path,
        imageUrl: image.original_url || image.url || null,
        ts: Date.now(),
      };

      if (!payload.workflow && !payload.prompt) {
        throw new Error(t("modalNoMetadata"));
      }

      storeUndeliveredWorkflowPayload(payload);
      const sentToExistingPage = await trySendWorkflowToExistingComfyPage(payload);

      if (!sentToExistingPage) {
        throw new Error(t("workflowNoComfyPage"));
      }
      clearPendingWorkflowPayload();
    }, {
      pending: t("operationSendWorkflow"),
      success: t("workflowSendSuccess"),
      error: (error) => (error instanceof Error ? error.message : t("modalNoMetadata")),
    }).catch(() => undefined);
  }, [confirm, runOperation, t]);

  const handleApplyImageLoraStack = useCallback(async (
    image: ImageRecord,
    selectedLoras?: ImageRecipeLoraManagerItem[],
  ) => {
    let loraManager: ImageRecipeLoraManager | null = null;
    if (selectedLoras && selectedLoras.length > 0) {
      const enabled = selectedLoras.filter((item) => item && item.enabled !== false && typeof item.name === "string" && item.name.trim());
      if (!enabled.length) return;
      loraManager = {
        detected: true,
        raw_stack: "",
        loras: enabled,
      };
    } else {
      loraManager = await runOperation(async () => {
        const metadata = await galleryApi.getImageMetadata(image.relative_path);
        const stack = metadata.recipe?.lora_manager;
        if (
          stack?.detected &&
          Array.isArray(stack.loras) &&
          stack.loras.some((item) => item && item.enabled !== false && typeof item.name === "string" && item.name.trim())
        ) {
          return stack;
        }
        const fallbackLoras = metadata.recipe?.loras ?? [];
        const usableFallback: ImageRecipeLoraManagerItem[] = fallbackLoras
          .filter((item) => item && typeof item.name === "string" && item.name.trim())
          .map((item) => ({ ...item, enabled: true }));
        if (usableFallback.length > 0) {
          return {
            detected: true,
            raw_stack: "",
            loras: usableFallback,
          };
        }
        throw new Error(t("loraStackApplyNoStack"));
      }, {
        pending: t("loraStackReading"),
        error: (error) => (error instanceof Error ? error.message : t("loraStackApplyNoStack")),
      }).catch(() => null);
    }
    if (!loraManager) return;

    const activeByName = new Map(
      loraManager.loras
        .filter((item) => item && item.enabled !== false && typeof item.name === "string" && item.name.trim())
        .map((item) => [item.name.trim(), item]),
    );
    const differentClipCount = [...activeByName.values()].filter((item) => {
      const model = Number(item.strength_model ?? 1);
      const clip = Number(item.strength_clip ?? model);
      return Number.isFinite(model) && Number.isFinite(clip) && model !== clip;
    }).length;
    const missingCount = [...activeByName.values()].filter((item) => item.local_status === "missing").length;
    const warningParts: string[] = [];
    if (differentClipCount) warningParts.push(t("loraStackClipWarning", { count: differentClipCount }));
    if (missingCount) warningParts.push(t("loraMissingWarning", { count: missingCount }));
    const choice = await choose({
      title: t("loraStackApply"),
      message: t("loraStackApplyConfirm", { name: image.relative_path, count: activeByName.size }) +
        (warningParts.length ? `\n${warningParts.join("\n")}` : ""),
      tone: "warning",
      confirmLabel: t("loraStackAppend"),
      alternativeLabel: t("loraStackReplace"),
      cancelLabel: t("libraryCancel"),
    });
    if (choice === "cancel") return;
    const mode: LoraStackApplyMode = choice === "confirm" ? "append" : "replace";

    await runOperation(async () => {
      const payload: LoraStackPayload = {
        id: `lora-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        mode,
        loraManager,
        image: image.relative_path,
        imageUrl: image.original_url || image.url || null,
        ts: Date.now(),
      };
      const result = await trySendLoraStackToExistingComfyPage(payload);
      if (result.outdatedBridge) throw new Error(t("loraStackBridgeOutdated"));
      if (!result.delivered) throw new Error(t("loraStackApplyNoComfyPage"));
      if (!result.ok) throw new Error(result.error || t("loraStackApplyNoTargetNode"));
      return result.summary;
    }, {
      pending: t("operationApplyLoraStack"),
      success: (summary) => summary
        ? t(mode === "append" ? "loraStackAppendedSuccess" : "loraStackReplacedSuccess",
          { count: summary.applied, name: summary.target })
        : t("loraStackApplySuccess"),
      successDetail: (summary) => summary
        ? t(mode === "append" ? "loraStackAppendDetail" : "loraStackReplaceDetail",
          { added: summary.added, updated: summary.updated, removed: summary.removed })
        : "",
      error: (error) => (error instanceof Error ? error.message : t("loraStackApplyNoStack")),
    }).catch(() => undefined);
  }, [choose, runOperation, t]);

  return {
    handleOpenImageWorkflow,
    handleApplyImageLoraStack,
  };
}
