from __future__ import annotations

import json
import re
from typing import Any


LORA_SYNTAX_RE = re.compile(r"<lora:([^:>]+):([^:>]+)(?::([^:>]+))?>", re.IGNORECASE)

# Secondary / post-processing sampler classes that should not displace the primary sampler
_SECONDARY_SAMPLER_KEYWORDS = (
    "facedetailer",
    "detailerforeach",
    "ultimatesdupscale",
    "detailer",
    "inpaint",
)
# Helper nodes that carry "steps" or "sampler_name" but are NOT samplers themselves
_SAMPLER_HELPER_TYPES = {
    "ksamplerselect",
    "kaloscopemosssigmas",
    "basicscheduler",
    "karrasscheduler",
    "exponentialscheduler",
    "polyexponentialscheduler",
    "vpscheduler",
    "sdturboscheduler",
    "alignyourstepsscheduler",
    "gitsscheduler",
    "beta_scheduler",
    "betascheduler",
    "sigmasscheduler",
}
_PRIMARY_SAMPLER_TYPES = {
    "ksampler",
    "ksampleradvanced",
    "ksampler (efficient)",
    "samplercustom",
    "samplercustomadvanced",
    "fls_samplerv4",
    "clownsharkksampler",
    "sharkksampler",
    "ksamplerwithrestart",
}

# Deterministic literal / string-combining / passthrough / routing node types
_LITERAL_TEXT_NODE_TYPES = {
    "PrimitiveString",
    "StringConstant",
    "PrimitiveStringMultiline",
    "StringConstantMultiline",
    "TextBoxMira",
    "PromptSelector",
    "Text (LoraManager)",
    "CLIPTextEncode",
    "CLIPTextEncodeSDXL",
    "CLIPTextEncodeFlux",
    "CLIPTextEncodeSD3",
    "CLIPTextEncodeHunyuanDiT",
    "CLIPTextEncodeLumina2",
}
_PASSTHROUGH_TEXT_NODE_TYPES = {
    "PreviewAny",
    "ShowText|pysssss",
    "easy showAnything",
    "PreviewTextNode",
    "Reroute",
    "SetNode",
    "GetNode",
}
_JOIN_TEXT_NODE_TYPES = {
    "JoinStringMulti",
    "StringConcatenate",
    "Text Concatenate",
    "CR Combine Prompt",
    "ConcatString",
    "StringJoin",
}
_SWITCH_NODE_TYPES = {
    "ComfySwitchNode",
    "easy ifElse",
    "Switch any [Crystools]",
}

# Explicit allow/deny classification for ComfyUI-Lora-Manager stack nodes
_LORA_MANAGER_STACK_CLASS_TYPES = {
    "lora loader (loramanager)",
    "lora stacker (loramanager)",
    "lora stack combiner (loramanager)",
    "wanvideo lora select (loramanager)",
    "wanvideo lora select from text (loramanager)",
    "create hook lora (loramanager)",
}
_LORA_MANAGER_NON_STACK_KEYWORDS = (
    "save image",
    "prompt (",
    "text (",
    "triggerword",
    "trigger word",
    "lora pool",
    "lora info",
    "lora cycler",
    "lora randomizer",
    "checkpoint loader",
    "unet loader",
    "debug metadata",
    "metadata overwrite",
)

LORA_MANAGER_STACK_KEYS = {"lora_stack", "lora_stack_data", "active_loras", "loaded_loras"}
LORA_MANAGER_STRUCTURED_KEYS = {"loras", "lora_stack_data", "active_loras", "loaded_loras"}
LORA_MANAGER_TEXT_KEYS = {"text", "lora_syntax", "lora_text"}

_MODEL_LOADER_TYPES = {
    "checkpointloadersimple",
    "checkpointloader",
    "checkpoint loader (loramanager)",
    "unetloader",
    "unet loader (loramanager)",
    "diffusionmodelloader",
    "unetloadergguf",
    "animaboosterloader",
    "gbokrloader",
    "nunchakufluxditloader",
    "nunchakuqwenimageloader",
}
_MODEL_INPUT_KEYS = (
    "ckpt_name",
    "checkpoint_name",
    "unet_name",
    "model_name",
    "diffusion_model",
    "model_path",
)

_CONTROL_AFTER_GENERATE = {"fixed", "increment", "decrement", "randomize"}


def _prompt_data(metadata: dict) -> dict[str, Any]:
    prompt = metadata.get("prompt")
    return prompt if isinstance(prompt, dict) else {}


def _node_inputs(node: Any) -> dict[str, Any]:
    if not isinstance(node, dict):
        return {}
    inputs = node.get("inputs")
    return inputs if isinstance(inputs, dict) else {}


def _class_type(node: Any) -> str:
    if not isinstance(node, dict):
        return ""
    value = node.get("class_type")
    return value if isinstance(value, str) else ""


def _string_input(inputs: dict[str, Any], *keys: str) -> str:
    for key in keys:
        value = inputs.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _recipe_scalar(value: Any) -> str | int | float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (str, int, float)):
        return value
    return None


def _recipe_int(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str):
        text = value.strip()
        if text.isdigit():
            return int(text)
    return None


def _recipe_float(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value.strip())
        except ValueError:
            return None
    return None


def _is_link_ref(value: Any) -> bool:
    return isinstance(value, (list, tuple)) and len(value) == 2 and isinstance(value[1], int)


def _resolve_reference_node(prompt_data: dict[str, Any], reference_value: Any) -> dict[str, Any] | None:
    if isinstance(reference_value, (list, tuple)) and reference_value:
        node = prompt_data.get(str(reference_value[0]))
        if isinstance(node, dict):
            return node
    return None


def _resolve_numeric_input(prompt_data: dict[str, Any], value: Any, *, key_hints: tuple[str, ...] = (), visited: set[str] | None = None) -> int | float | None:
    num = _recipe_float(value)
    if num is not None:
        return int(num) if isinstance(value, int) or (isinstance(num, float) and num.is_integer() and not isinstance(value, float)) else num
    if not _is_link_ref(value):
        return None
    visited = set() if visited is None else visited
    node_id = str(value[0])
    if node_id in visited or len(visited) >= 16:
        return None
    visited.add(node_id)
    node = prompt_data.get(node_id)
    if not isinstance(node, dict):
        return None
    inputs = _node_inputs(node)
    for k in (*key_hints, "value", "int", "float", "steps"):
        if k in inputs:
            resolved = _resolve_numeric_input(prompt_data, inputs[k], key_hints=key_hints, visited=visited)
            if resolved is not None:
                return resolved
    return None


def _resolve_string_input(prompt_data: dict[str, Any], value: Any, *, key_hints: tuple[str, ...] = (), visited: set[str] | None = None) -> str:
    if isinstance(value, str) and value.strip():
        return value.strip()
    if not _is_link_ref(value):
        return ""
    visited = set() if visited is None else visited
    node_id = str(value[0])
    if node_id in visited or len(visited) >= 16:
        return ""
    visited.add(node_id)
    node = prompt_data.get(node_id)
    if not isinstance(node, dict):
        return ""
    inputs = _node_inputs(node)
    for k in (*key_hints, "sampler_name", "scheduler", "value", "string"):
        if k in inputs:
            resolved = _resolve_string_input(prompt_data, inputs[k], key_hints=key_hints, visited=visited)
            if resolved:
                return resolved
    return ""


def _size_from_resolution_node(node: dict[str, Any] | None) -> tuple[int | None, int | None]:
    if not isinstance(node, dict):
        return None, None
    inputs = _node_inputs(node)
    width = _recipe_int(inputs.get("width"))
    height = _recipe_int(inputs.get("height"))
    if width and height and width > 0 and height > 0:
        return width, height
    raw_json = inputs.get("resolution_json")
    if isinstance(raw_json, str) and raw_json.strip().startswith("{"):
        try:
            parsed = json.loads(raw_json)
        except Exception:
            parsed = None
        if isinstance(parsed, dict):
            w = _recipe_int(parsed.get("width"))
            h = _recipe_int(parsed.get("height"))
            if w and h and w > 0 and h > 0:
                return w, h
    return None, None


def _size_from_prompt(prompt_data: dict[str, Any], sampler_inputs: dict[str, Any] | None = None) -> tuple[str, int | None, int | None]:
    latent_node = _resolve_reference_node(prompt_data, sampler_inputs.get("latent_image")) if sampler_inputs else None
    if latent_node and _class_type(latent_node) in _SWITCH_NODE_TYPES:
        l_inputs = _node_inputs(latent_node)
        sw = l_inputs.get("switch", l_inputs.get("boolean"))
        if isinstance(sw, bool):
            latent_node = _resolve_reference_node(prompt_data, l_inputs.get("on_true" if sw else "on_false")) or latent_node
    candidates: list[dict[str, Any]] = []
    if latent_node:
        candidates.append(latent_node)
    candidates.extend(
        node
        for node in prompt_data.values()
        if isinstance(node, dict) and node is not latent_node and "latent" in _class_type(node).lower()
    )
    candidates.extend(
        node
        for node in prompt_data.values()
        if isinstance(node, dict) and node not in candidates
    )

    for node in candidates:
        width, height = _size_from_resolution_node(node)
        if width and height:
            return f"{width}x{height}", width, height
        inputs = _node_inputs(node)
        w_ref = _resolve_reference_node(prompt_data, inputs.get("width"))
        h_ref = _resolve_reference_node(prompt_data, inputs.get("height"))
        if w_ref is not None and w_ref is h_ref:
            width, height = _size_from_resolution_node(w_ref)
            if width and height:
                return f"{width}x{height}", width, height

    return "", None, None


def _is_sampler_helper(class_type_lower: str) -> bool:
    if class_type_lower in _SAMPLER_HELPER_TYPES:
        return True
    return class_type_lower.endswith("scheduler") or class_type_lower.endswith("sigmas") or class_type_lower == "ksamplerselect"


def _is_secondary_sampler(class_type_lower: str) -> bool:
    return any(keyword in class_type_lower for keyword in _SECONDARY_SAMPLER_KEYWORDS)


def _is_sampler_node(node: Any) -> bool:
    if not isinstance(node, dict):
        return False
    ct = _class_type(node).lower()
    if _is_sampler_helper(ct):
        return False
    inputs = _node_inputs(node)
    if ct in _PRIMARY_SAMPLER_TYPES:
        return True
    if "steps" in inputs and any(key in inputs for key in ("sampler_name", "sampler", "cfg")):
        return True
    if "sigmas" in inputs and ("sampler" in inputs or "cfg" in inputs):
        return True
    return False


def _sampler_nodes(prompt_data: dict[str, Any]) -> list[dict[str, Any]]:
    return [node for node in prompt_data.values() if _is_sampler_node(node)]


def _select_primary_sampler(nodes: list[dict[str, Any]]) -> tuple[dict[str, Any] | None, bool]:
    """Return (primary_sampler_node, is_ambiguous_multi_sampler)."""
    if not nodes:
        return None, False
    if len(nodes) == 1:
        return nodes[0], False

    primary_pool = [n for n in nodes if not _is_secondary_sampler(_class_type(n).lower())]
    if len(primary_pool) == 1:
        return primary_pool[0], False
    if not primary_pool:
        return None, True

    # Distinguish a single full-denoise first-pass sampler from low-denoise hires/refine passes.
    full_pass = []
    refine_pass = []
    for node in primary_pool:
        denoise = _recipe_float(_node_inputs(node).get("denoise"))
        if denoise is None:
            # SamplerCustom without explicit denoise is typically the primary pass
            if "samplercustom" in _class_type(node).lower():
                full_pass.append(node)
            else:
                # Generic KSampler without denoise cannot be distinguished from another identical KSampler
                return None, True
        elif denoise >= 0.8:
            full_pass.append(node)
        else:
            refine_pass.append(node)

    if len(full_pass) == 1 and refine_pass:
        return full_pass[0], False

    return None, True


def _find_sampler_node(prompt_data: dict[str, Any]) -> dict[str, Any] | None:
    node, _ = _select_primary_sampler(_sampler_nodes(prompt_data))
    return node


def _extract_trigger_words_from_toggle(value: Any) -> str:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, dict) and isinstance(value.get("__value__"), list):
        value = value["__value__"]
    if not isinstance(value, list):
        return ""
    tokens: list[str] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        if item.get("active") is False:
            continue
        text = item.get("text")
        if isinstance(text, str) and text.strip():
            strength = _recipe_float(item.get("strength"))
            cleaned = text.strip()
            if strength is not None and strength != 1.0:
                tokens.append(f"({cleaned}:{strength:g})")
            else:
                tokens.append(cleaned)
    return ", ".join(tokens)


def _join_non_empty(parts: list[str], delimiter: str = ", ") -> str:
    cleaned = [part.strip() for part in parts if isinstance(part, str) and part.strip()]
    if not cleaned:
        return ""
    return delimiter.join(cleaned)


def _literal_text(prompt_data: dict[str, Any], value: Any, visited: set[str] | None = None, snapshots: dict | None = None) -> str | None:
    if isinstance(value, str):
        return value
    if isinstance(value, list) and len(value) == 1 and isinstance(value[0], str):
        return value[0]
    visited = set() if visited is None else visited
    if not isinstance(value, (list, tuple)) or len(value) != 2 or not isinstance(value[1], int):
        return None
    node_id = str(value[0])
    if node_id in visited or len(visited) >= 48:
        return None
    visited = visited | {node_id}
    node = prompt_data.get(node_id)
    if not isinstance(node, dict):
        return None

    class_type = _class_type(node)
    inputs = _node_inputs(node)

    if class_type == "UniversalPromptSnapshot":
        snapshot = (snapshots or {}).get(node_id, {})
        return snapshot.get("text") if isinstance(snapshot, dict) and isinstance(snapshot.get("text"), str) else None

    if class_type in _LITERAL_TEXT_NODE_TYPES:
        for key in ("text", "value", "string", "prompt", "text_g", "text_l", "clip_l", "t5xxl"):
            if key in inputs:
                return _literal_text(prompt_data, inputs[key], visited, snapshots)
        return None

    if class_type == "Prompt (LoraManager)":
        main_text = _literal_text(prompt_data, inputs.get("text"), visited, snapshots)
        trigger_text = None
        if "trigger_words" in inputs:
            trigger_text = _literal_text(prompt_data, inputs.get("trigger_words"), visited, snapshots)
        if main_text is None and trigger_text is None:
            return None
        return _join_non_empty([trigger_text or "", main_text or ""], ", ")

    if class_type == "TriggerWord Toggle (LoraManager)":
        for key in ("toggle_trigger_words", "trigger_words_list", "tags"):
            if key in inputs:
                extracted = _extract_trigger_words_from_toggle(inputs[key])
                if extracted:
                    return extracted
        if "trigger_words" in inputs and isinstance(inputs["trigger_words"], str):
            return inputs["trigger_words"].strip()
        return ""

    if class_type in _PASSTHROUGH_TEXT_NODE_TYPES:
        for key in ("source", "text_0", "text", "anything", "value", "string"):
            if key in inputs:
                candidate = inputs[key]
                if isinstance(candidate, str) and candidate.strip():
                    return candidate
                if not _is_link_ref(candidate) and isinstance(candidate, list) and len(candidate) == 1 and isinstance(candidate[0], str):
                    return candidate[0]
                resolved = _literal_text(prompt_data, candidate, visited, snapshots)
                if resolved is not None:
                    return resolved
        return None

    if class_type in _SWITCH_NODE_TYPES:
        switch_val = inputs.get("switch", inputs.get("boolean"))
        if isinstance(switch_val, bool):
            branch_key = "on_true" if switch_val else "on_false"
            if branch_key in inputs:
                return _literal_text(prompt_data, inputs[branch_key], visited, snapshots)
        return None

    if class_type in _JOIN_TEXT_NODE_TYPES:
        delimiter = inputs.get("delimiter")
        if not isinstance(delimiter, str):
            delimiter = " " if class_type == "JoinStringMulti" else ", "
        parts: list[str] = []
        # Collect ordered string_1..string_N or string_a/string_b or text_a/text_b
        numbered = sorted(
            ((int(m.group(1)), k) for k in inputs for m in [re.match(r"^(?:string|text)_(\d+)$", k)] if m),
            key=lambda pair: pair[0],
        )
        keys = [k for _, k in numbered] if numbered else [
            k for k in ("string_a", "string_b", "string_c", "text_a", "text_b", "text_c", "part1", "part2", "part3", "part4")
            if k in inputs
        ]
        resolved_any = False
        for key in keys:
            part = _literal_text(prompt_data, inputs[key], visited, snapshots)
            if part is None:
                continue
            resolved_any = True
            if part.strip():
                parts.append(part.strip())
        if not resolved_any:
            return None
        return delimiter.join(parts)

    # Never guess dynamic / randomizer node outputs (e.g. UniversalJsonSegmentRandomizer).
    return None


def _extract_prompt_from_conditioning_node(
    prompt_data: dict[str, Any],
    node: dict[str, Any] | None,
    *,
    snapshots: dict | None = None,
    visited: set[str] | None = None,
) -> str | None:
    if not isinstance(node, dict):
        return None
    visited = set() if visited is None else visited
    ct = _class_type(node)
    inputs = _node_inputs(node)

    if ct == "Prompt (LoraManager)":
        main_text = _literal_text(prompt_data, inputs.get("text"), visited, snapshots)
        trigger_text = _literal_text(prompt_data, inputs.get("trigger_words"), visited, snapshots) if "trigger_words" in inputs else None
        if main_text is None and trigger_text is None:
            return None
        return _join_non_empty([trigger_text or "", main_text or ""], ", ")

    # Standard CLIPTextEncode / SDXL / Flux
    for key in ("text", "text_g", "clip_l", "t5xxl"):
        if key in inputs:
            resolved = _literal_text(prompt_data, inputs[key], visited, snapshots)
            if resolved is not None:
                return resolved

    # Conditioning passthrough wrappers (e.g. ConditioningSetTimestepRange, FluxGuidance, ControlNetApply)
    for key in ("conditioning", "positive", "conditioning_1"):
        ref = inputs.get(key)
        if _is_link_ref(ref):
            ref_id = str(ref[0])
            if ref_id not in visited and len(visited) < 24:
                upstream = prompt_data.get(ref_id)
                resolved = _extract_prompt_from_conditioning_node(
                    prompt_data, upstream, snapshots=snapshots, visited=visited | {ref_id}
                )
                if resolved is not None:
                    return resolved
    return None


# ---------------------------------------------------------------------------
# A1111 / LoraManager `parameters` text parser
# ---------------------------------------------------------------------------

_A1111_META_LINE_RE = re.compile(r"(?:^|\n)(Steps:\s*\d+[^\n]*)$", re.IGNORECASE)
_A1111_KV_RE = re.compile(r'([A-Za-z0-9 _-]+?):\s*("([^"]*)"|[^,]+)(?:,\s*|$)')


def _parse_a1111_parameters(raw_text: Any) -> dict[str, Any]:
    if not isinstance(raw_text, str) or not raw_text.strip():
        return {}
    text = raw_text.strip()
    meta_line = ""
    body = text
    meta_match = _A1111_META_LINE_RE.search(text)
    if meta_match:
        meta_line = meta_match.group(1).strip()
        body = text[: meta_match.start()].strip()

    positive = body
    negative = ""
    neg_marker = "\nNegative prompt:"
    if neg_marker in body:
        pos_part, neg_part = body.split(neg_marker, 1)
        positive = pos_part.strip()
        negative = neg_part.strip()
    elif body.startswith("Negative prompt:"):
        positive = ""
        negative = body[len("Negative prompt:") :].strip()

    parsed: dict[str, Any] = {
        "positive_prompt": positive,
        "negative_prompt": negative,
        "checkpoint": "",
        "loras": _parse_lora_syntax(positive),
        "width": None,
        "height": None,
        "size": "",
        "seed": None,
        "steps": None,
        "cfg": None,
        "sampler": "",
        "scheduler": "",
        "denoise": None,
    }

    if meta_line:
        for match in _A1111_KV_RE.finditer(meta_line):
            key = match.group(1).strip().lower()
            val = (match.group(3) if match.group(3) is not None else match.group(2)).strip()
            if key == "steps":
                parsed["steps"] = _recipe_int(val)
            elif key == "sampler":
                parsed["sampler"] = val
            elif key in {"schedule type", "scheduler"}:
                parsed["scheduler"] = val
            elif key in {"cfg scale", "cfg"}:
                parsed["cfg"] = _recipe_float(val)
            elif key == "seed":
                parsed["seed"] = _recipe_int(val) or val
            elif key == "model":
                parsed["checkpoint"] = val
            elif key in {"denoising strength", "denoise"}:
                parsed["denoise"] = _recipe_float(val)
            elif key == "size" and "x" in val.lower():
                parts = val.lower().split("x", 1)
                w, h = _recipe_int(parts[0]), _recipe_int(parts[1])
                if w and h:
                    parsed["width"] = w
                    parsed["height"] = h
                    parsed["size"] = f"{w}x{h}"

    return parsed


# ---------------------------------------------------------------------------
# Workflow-Only graph parser (handles workflow-only PNGs & Subgraphs)
# ---------------------------------------------------------------------------

def _iter_workflow_graphs(workflow: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    """Yield (scope_prefix, graph_dict) for root workflow and all embedded subgraphs."""
    graphs: list[tuple[str, dict[str, Any]]] = [("", workflow)]
    definitions = workflow.get("definitions")
    if isinstance(definitions, dict):
        subgraphs = definitions.get("subgraphs")
        if isinstance(subgraphs, list):
            for idx, sg in enumerate(subgraphs):
                if isinstance(sg, dict):
                    sg_id = str(sg.get("id") or f"sg_{idx}")
                    graphs.append((f"{sg_id}:", sg))
    return graphs


def _workflow_nodes(metadata: dict, *, include_inactive: bool = False) -> list[dict[str, Any]]:
    workflow = metadata.get("workflow")
    if not isinstance(workflow, dict):
        return []
    result: list[dict[str, Any]] = []
    for _prefix, graph in _iter_workflow_graphs(workflow):
        nodes = graph.get("nodes")
        if not isinstance(nodes, list):
            continue
        for node in nodes:
            if not isinstance(node, dict):
                continue
            mode = node.get("mode", 0)
            if not include_inactive and mode in (2, 4):
                continue
            result.append(node)
    return result


def _workflow_widget_named_values(node: dict[str, Any]) -> dict[str, Any]:
    properties = node.get("properties")
    widget_ids = properties.get("__lm_widget_ids") if isinstance(properties, dict) else None
    widget_values = node.get("widgets_values")
    if isinstance(widget_ids, list) and isinstance(widget_values, list):
        named_values: dict[str, Any] = {}
        for index, key in enumerate(widget_ids):
            if not isinstance(key, str) or index >= len(widget_values):
                continue
            named_values[key] = widget_values[index]
        return named_values

    if isinstance(widget_values, dict):
        return dict(widget_values)

    inputs = node.get("inputs")
    if not isinstance(inputs, list) or not isinstance(widget_values, list):
        return {}

    widget_names = [
        inp["widget"]["name"]
        for inp in inputs
        if isinstance(inp, dict) and isinstance(inp.get("widget"), dict) and isinstance(inp["widget"].get("name"), str)
    ]
    if not widget_names:
        return {}

    named: dict[str, Any] = {}
    val_idx = 0
    for name in widget_names:
        if val_idx >= len(widget_values):
            break
        # Skip leading LoRA Manager autocomplete metadata object if not declared in inputs
        if (
            name == "text"
            and isinstance(widget_values[val_idx], dict)
            and widget_values[val_idx].get("textWidgetName") == "text"
        ):
            val_idx += 1
            if val_idx >= len(widget_values):
                break
        named[name] = widget_values[val_idx]
        val_idx += 1
        # ComfyUI adds an implicit control_after_generate widget right after seed / noise_seed
        if name in {"seed", "noise_seed"} and val_idx < len(widget_values):
            if isinstance(widget_values[val_idx], str) and widget_values[val_idx] in _CONTROL_AFTER_GENERATE:
                val_idx += 1
            elif widget_values[val_idx] is None and name == "seed":
                val_idx += 1

    # Lora Loader (LoraManager) appends the structured `loras` array after `text`
    if "loras" not in named and val_idx < len(widget_values):
        remaining = widget_values[val_idx]
        if isinstance(remaining, list) or (isinstance(remaining, dict) and isinstance(remaining.get("__value__"), list)):
            named["loras"] = remaining

    return named


def _build_workflow_link_map(graph: dict[str, Any]) -> dict[int, tuple[int, int]]:
    """Map link_id -> (origin_node_id, origin_slot)."""
    link_map: dict[int, tuple[int, int]] = {}
    links = graph.get("links")
    if isinstance(links, list):
        for entry in links:
            if isinstance(entry, list) and len(entry) >= 3:
                try:
                    link_map[int(entry[0])] = (int(entry[1]), int(entry[2]))
                except (TypeError, ValueError):
                    continue
            elif isinstance(entry, dict) and "id" in entry and "origin_id" in entry:
                try:
                    link_map[int(entry["id"])] = (int(entry["origin_id"]), int(entry.get("origin_slot", 0)))
                except (TypeError, ValueError):
                    continue
    return link_map


def _extract_workflow_text(
    node: dict[str, Any],
    nodes_by_id: dict[int, dict[str, Any]],
    link_map: dict[int, tuple[int, int]],
    show_text_by_origin: dict[int, str],
    visited: set[int] | None = None,
) -> str | None:
    nid = node.get("id")
    if not isinstance(nid, int):
        return None
    visited = set() if visited is None else visited
    if nid in visited or len(visited) >= 48:
        return None
    visited = visited | {nid}

    if node.get("mode", 0) in (2, 4):
        return None

    node_type = str(node.get("type") or "")
    wv = node.get("widgets_values")
    named = _workflow_widget_named_values(node)
    inputs = node.get("inputs") if isinstance(node.get("inputs"), list) else []

    def resolve_input_link(name: str) -> str | None:
        for inp in inputs:
            if isinstance(inp, dict) and inp.get("name") == name and inp.get("link") is not None:
                origin = link_map.get(int(inp["link"]))
                if origin:
                    origin_node = nodes_by_id.get(origin[0])
                    if origin_node:
                        return _extract_workflow_text(origin_node, nodes_by_id, link_map, show_text_by_origin, visited)
        return None

    # ShowText|pysssss stores the actual evaluated runtime string in widgets_values[0]
    if node_type == "ShowText|pysssss":
        if isinstance(wv, list) and wv:
            first = wv[0]
            if isinstance(first, list) and first and isinstance(first[0], str) and first[0].strip():
                return first[0].strip()
            if isinstance(first, str) and first.strip():
                return first.strip()
        return resolve_input_link("text")

    if node_type == "TriggerWord Toggle (LoraManager)":
        if isinstance(wv, list):
            for item in reversed(wv):
                extracted = _extract_trigger_words_from_toggle(item)
                if extracted:
                    return extracted
        return ""

    if node_type in _JOIN_TEXT_NODE_TYPES:
        # If a ShowText|pysssss node is tapped onto this JoinStringMulti output, it has the exact evaluated text!
        if nid in show_text_by_origin and show_text_by_origin[nid].strip():
            return show_text_by_origin[nid].strip()
        delimiter = named.get("delimiter")
        if not isinstance(delimiter, str):
            delimiter = " " if node_type == "JoinStringMulti" else ", "
        parts: list[str] = []
        for inp in inputs:
            if not isinstance(inp, dict):
                continue
            iname = str(inp.get("name") or "")
            if not (re.match(r"^(?:string|text)_(\d+|[a-z])$", iname) or iname.startswith("part")):
                continue
            if inp.get("link") is not None:
                part = resolve_input_link(iname)
                if part and part.strip():
                    parts.append(part.strip())
            elif isinstance(named.get(iname), str) and named[iname].strip():
                parts.append(named[iname].strip())
        return delimiter.join(parts) if parts else None

    if node_type == "Prompt (LoraManager)":
        main_text = resolve_input_link("text")
        if main_text is None:
            raw = named.get("text")
            if isinstance(raw, str):
                main_text = raw
        trigger_text = resolve_input_link("trigger_words")
        if main_text is None and trigger_text is None:
            return None
        return _join_non_empty([trigger_text or "", main_text or ""], ", ")

    if node_type in _SWITCH_NODE_TYPES:
        switch_val = named.get("switch", named.get("boolean"))
        if isinstance(switch_val, bool):
            return resolve_input_link("on_true" if switch_val else "on_false")
        return None

    if node_type in _PASSTHROUGH_TEXT_NODE_TYPES:
        for k in ("source", "text", "anything", "value", "string"):
            linked = resolve_input_link(k)
            if linked is not None:
                return linked
        return None

    if node_type in _LITERAL_TEXT_NODE_TYPES:
        linked = resolve_input_link("text")
        if linked is not None:
            return linked
        for key in ("text", "value", "string", "prompt"):
            val = named.get(key)
            if isinstance(val, str):
                return val
        if isinstance(wv, list) and wv and isinstance(wv[0], str):
            return wv[0]
        return None

    return None


def _extract_from_workflow_only(metadata: dict) -> dict[str, Any]:
    workflow = metadata.get("workflow")
    if not isinstance(workflow, dict):
        return {}

    all_samplers: list[tuple[dict[str, Any], dict[int, dict[str, Any]], dict[int, tuple[int, int]], dict[int, str], dict[str, Any]]] = []
    checkpoint = ""
    width: int | None = None
    height: int | None = None
    size_str = ""
    workflow_loras: list[dict[str, Any]] = []

    for _prefix, graph in _iter_workflow_graphs(workflow):
        raw_nodes = graph.get("nodes")
        if not isinstance(raw_nodes, list):
            continue
        active_nodes = [n for n in raw_nodes if isinstance(n, dict) and n.get("mode", 0) not in (2, 4)]
        nodes_by_id = {int(n["id"]): n for n in active_nodes if isinstance(n.get("id"), int)}
        link_map = _build_workflow_link_map(graph)

        # Index ShowText|pysssss evaluated runtime texts by their upstream origin node ID
        show_text_by_origin: dict[int, str] = {}
        for n in active_nodes:
            if n.get("type") == "ShowText|pysssss":
                wv = n.get("widgets_values")
                shown = ""
                if isinstance(wv, list) and wv:
                    first = wv[0]
                    if isinstance(first, list) and first and isinstance(first[0], str):
                        shown = first[0].strip()
                    elif isinstance(first, str):
                        shown = first.strip()
                if shown:
                    for inp in n.get("inputs") or []:
                        if isinstance(inp, dict) and inp.get("link") is not None:
                            origin = link_map.get(int(inp["link"]))
                            if origin:
                                show_text_by_origin[origin[0]] = shown

        for n in active_nodes:
            ntype = str(n.get("type") or "")
            ntype_l = ntype.lower()
            named = _workflow_widget_named_values(n)

            if not checkpoint and (ntype_l in _MODEL_LOADER_TYPES or "checkpoint" in ntype_l or "unetloader" in ntype_l):
                for key in _MODEL_INPUT_KEYS:
                    if isinstance(named.get(key), str) and named[key].strip():
                        checkpoint = named[key].strip()
                        break
                if not checkpoint and isinstance(n.get("widgets_values"), list) and n["widgets_values"]:
                    first_val = n["widgets_values"][0]
                    if isinstance(first_val, str) and first_val.strip():
                        checkpoint = first_val.strip()

            if not size_str and ("latent" in ntype_l or "resolution" in ntype_l):
                w = _recipe_int(named.get("width"))
                h = _recipe_int(named.get("height"))
                if w and h and w > 0 and h > 0:
                    width, height, size_str = w, h, f"{w}x{h}"

            if "lora" in ntype_l and not _looks_like_lora_manager_node(n):
                lname = _string_input(named, "lora_name", "lora", "name")
                if lname:
                    workflow_loras.append({
                        "name": lname,
                        "strength_model": _recipe_scalar(named.get("strength_model", named.get("strength"))),
                        "strength_clip": _recipe_scalar(named.get("strength_clip")),
                    })

            if not _is_sampler_helper(ntype_l) and (
                ntype_l in _PRIMARY_SAMPLER_TYPES
                or ("steps" in named and any(k in named for k in ("sampler_name", "sampler", "cfg")))
                or ("sigmas" in named and "cfg" in named)
            ):
                all_samplers.append((n, nodes_by_id, link_map, show_text_by_origin, named))

    # Pick the primary sampler among active workflow samplers
    chosen = None
    if len(all_samplers) == 1:
        chosen = all_samplers[0]
    elif len(all_samplers) > 1:
        primary_only = [s for s in all_samplers if not _is_secondary_sampler(str(s[0].get("type") or "").lower())]
        if len(primary_only) == 1:
            chosen = primary_only[0]
        elif len(primary_only) > 1:
            full_pass = [
                s for s in primary_only
                if (_recipe_float(s[4].get("denoise")) or 1.0) >= 0.8
                and "efficient" not in str(s[0].get("type") or "").lower()
            ]
            if len(full_pass) == 1:
                chosen = full_pass[0]
            else:
                # Fallback: prefer highest denoise (first-pass KSampler)
                full_pass_any = [s for s in primary_only if (_recipe_float(s[4].get("denoise")) or 0.0) >= 0.8]
                if len(full_pass_any) == 1:
                    chosen = full_pass_any[0]

    result: dict[str, Any] = {
        "positive_prompt": "",
        "negative_prompt": "",
        "prompt_resolved": False,
        "checkpoint": checkpoint,
        "loras": workflow_loras,
        "width": width,
        "height": height,
        "size": size_str,
        "seed": None,
        "steps": None,
        "cfg": None,
        "sampler": "",
        "scheduler": "",
        "denoise": None,
    }

    if chosen:
        snode, nodes_by_id, link_map, show_text_by_origin, named = chosen
        result["seed"] = _recipe_scalar(named.get("seed", named.get("noise_seed")))
        result["steps"] = _recipe_scalar(named.get("steps"))
        result["cfg"] = _recipe_scalar(named.get("cfg"))
        result["sampler"] = str(named.get("sampler_name") or named.get("sampler") or "")
        result["scheduler"] = str(named.get("scheduler") or "")
        result["denoise"] = _recipe_scalar(named.get("denoise"))

        s_inputs = snode.get("inputs") if isinstance(snode.get("inputs"), list) else []
        for inp in s_inputs:
            if not isinstance(inp, dict) or inp.get("link") is None:
                continue
            iname = inp.get("name")
            origin = link_map.get(int(inp["link"]))
            if not origin:
                continue
            origin_node = nodes_by_id.get(origin[0])
            if not origin_node:
                continue
            if iname == "positive":
                pos = _extract_workflow_text(origin_node, nodes_by_id, link_map, show_text_by_origin)
                if isinstance(pos, str) and pos.strip():
                    result["positive_prompt"] = pos.strip()
                    result["prompt_resolved"] = True
            elif iname == "negative":
                neg = _extract_workflow_text(origin_node, nodes_by_id, link_map, show_text_by_origin)
                if isinstance(neg, str):
                    result["negative_prompt"] = neg.strip()
            elif iname == "sigmas" and result["steps"] is None:
                onamed = _workflow_widget_named_values(origin_node)
                result["steps"] = _recipe_scalar(onamed.get("steps"))
            elif iname == "sampler" and not result["sampler"]:
                onamed = _workflow_widget_named_values(origin_node)
                result["sampler"] = str(onamed.get("sampler_name") or "")

    return result


# ---------------------------------------------------------------------------
# Public API: build_prompt_summary, extract_artist_prompts, extract_generation_recipe
# ---------------------------------------------------------------------------

def build_prompt_summary(metadata: dict) -> dict:
    summary: dict[str, Any] = {
        "positive_prompt": "",
        "negative_prompt": "",
        "prompt_resolved": False,
        "size": "",
        "seed": None,
        "steps": None,
        "sampler": "",
        "cfg": None,
        "scheduler": "",
        "denoise": None,
    }

    prompt_data = _prompt_data(metadata)
    snapshots = metadata.get("universal_prompt_snapshots", {})
    if isinstance(snapshots, str):
        try:
            snapshots = json.loads(snapshots)
        except (ValueError, TypeError):
            snapshots = {}
    if not isinstance(snapshots, dict):
        snapshots = {}

    ambiguous_multi = False
    if prompt_data:
        sampler_node, ambiguous_multi = _select_primary_sampler(_sampler_nodes(prompt_data))
        sampler_inputs = _node_inputs(sampler_node)
        if sampler_node:
            summary["seed"] = sampler_inputs.get("seed", sampler_inputs.get("noise_seed"))
            summary["steps"] = _resolve_numeric_input(prompt_data, sampler_inputs.get("steps"), key_hints=("steps",))
            if summary["steps"] is None and "sigmas" in sampler_inputs:
                summary["steps"] = _resolve_numeric_input(prompt_data, sampler_inputs.get("sigmas"), key_hints=("steps",))
            summary["cfg"] = _resolve_numeric_input(prompt_data, sampler_inputs.get("cfg"), key_hints=("cfg",))
            summary["sampler"] = _resolve_string_input(
                prompt_data,
                sampler_inputs.get("sampler_name", sampler_inputs.get("sampler", "")),
                key_hints=("sampler_name",),
            )
            summary["scheduler"] = _resolve_string_input(
                prompt_data,
                sampler_inputs.get("scheduler", ""),
                key_hints=("scheduler",),
            )
            summary["denoise"] = sampler_inputs.get("denoise")

            positive_node = _resolve_reference_node(prompt_data, sampler_inputs.get("positive"))
            negative_node = _resolve_reference_node(prompt_data, sampler_inputs.get("negative"))

            positive_text = _extract_prompt_from_conditioning_node(prompt_data, positive_node, snapshots=snapshots) if positive_node else None
            negative_text = _extract_prompt_from_conditioning_node(prompt_data, negative_node, snapshots=snapshots) if negative_node else None
            summary["prompt_resolved"] = positive_text is not None and (
                not sampler_inputs.get("negative") or negative_text is not None
            )
            if isinstance(positive_text, str):
                summary["positive_prompt"] = positive_text
            if isinstance(negative_text, str):
                summary["negative_prompt"] = negative_text

        size, _, _ = _size_from_prompt(prompt_data, sampler_inputs)
        summary["size"] = size

    # Merge A1111 / LoraManager `parameters` if present (fills gaps or serves as primary when no prompt)
    a1111 = _parse_a1111_parameters(metadata.get("parameters"))
    if a1111 and not ambiguous_multi:
        if not summary["positive_prompt"] and a1111.get("positive_prompt"):
            summary["positive_prompt"] = a1111["positive_prompt"]
            summary["prompt_resolved"] = True
        if not summary["negative_prompt"] and a1111.get("negative_prompt"):
            summary["negative_prompt"] = a1111["negative_prompt"]
        for key in ("size", "seed", "steps", "sampler", "cfg", "scheduler", "denoise"):
            if summary[key] in (None, "") and a1111.get(key) not in (None, ""):
                summary[key] = a1111[key]

    # Workflow-only fallback (essential for Save Image (LoraManager) workflow-only PNGs)
    if not prompt_data and isinstance(metadata.get("workflow"), dict):
        wf_data = _extract_from_workflow_only(metadata)
        if not summary["positive_prompt"] and wf_data.get("positive_prompt"):
            summary["positive_prompt"] = wf_data["positive_prompt"]
            summary["prompt_resolved"] = bool(wf_data.get("prompt_resolved"))
        if not summary["negative_prompt"] and wf_data.get("negative_prompt"):
            summary["negative_prompt"] = wf_data["negative_prompt"]
        for key in ("size", "seed", "steps", "sampler", "cfg", "scheduler", "denoise"):
            if summary[key] in (None, "") and wf_data.get(key) not in (None, ""):
                summary[key] = wf_data[key]

    return summary


def extract_artist_prompts(metadata: dict) -> list[str]:
    prompt_data = _prompt_data(metadata)
    results: list[str] = []

    for node in prompt_data.values():
        inputs = _node_inputs(node)
        if _class_type(node) in {"UniversalTextExtractor", "UniversalJsonSegmentRandomizer"}:
            file_name = inputs.get("file_name")
            if file_name:
                results.append(f"[Extractor: {file_name}]")

        text = inputs.get("text")
        if isinstance(text, str) and ("by " in text.lower() or "artist" in text.lower() or "@" in text):
            results.append(text[:300])

    if not results:
        summary = build_prompt_summary(metadata)
        pos = summary.get("positive_prompt", "")
        if isinstance(pos, str) and ("by " in pos.lower() or "artist" in pos.lower() or "@" in pos):
            results.append(pos[:300])

    deduped: list[str] = []
    seen = set()
    for item in results:
        if item not in seen:
            seen.add(item)
            deduped.append(item)
    return deduped


def _extract_checkpoint(prompt_data: dict[str, Any]) -> str:
    # First pass: dedicated checkpoint / UNET / diffusion model loaders
    for node in prompt_data.values():
        inputs = _node_inputs(node)
        class_type = _class_type(node).lower()
        if class_type in _MODEL_LOADER_TYPES or "checkpoint" in class_type or "ckpt" in class_type or "unet" in class_type:
            checkpoint = _string_input(inputs, *_MODEL_INPUT_KEYS)
            if checkpoint:
                return checkpoint
    return ""


def _extract_loras(prompt_data: dict[str, Any]) -> list[dict[str, Any]]:
    loras: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str]] = set()
    for node in prompt_data.values():
        inputs = _node_inputs(node)
        class_type = _class_type(node).lower()
        if "lora" not in class_type and "lora_name" not in inputs:
            continue
        if _looks_like_lora_manager_node(node):
            continue

        name = _string_input(inputs, "lora_name", "lora", "name")
        if not name:
            continue

        strength_model = _recipe_scalar(inputs.get("strength_model", inputs.get("strength", None)))
        strength_clip = _recipe_scalar(inputs.get("strength_clip", None))
        fingerprint = (name, str(strength_model), str(strength_clip))
        if fingerprint in seen:
            continue
        seen.add(fingerprint)
        loras.append(
            {
                "name": name,
                "strength_model": strength_model,
                "strength_clip": strength_clip,
            }
        )
    return loras


def _node_label(node: Any) -> str:
    if not isinstance(node, dict):
        return ""
    parts = []
    for key in ("class_type", "type", "title", "name"):
        value = node.get(key)
        if isinstance(value, str):
            parts.append(value)
    return " ".join(parts)


def _looks_like_lora_manager_node(node: Any) -> bool:
    if not isinstance(node, dict):
        return False
    raw_type = str(node.get("class_type") or node.get("type") or "").strip().lower()
    if raw_type in _LORA_MANAGER_STACK_CLASS_TYPES:
        return True
    label = _node_label(node).lower()
    if any(excluded in raw_type or excluded in label for excluded in _LORA_MANAGER_NON_STACK_KEYWORDS):
        return False
    if "loramanager" in label or "lora manager" in label:
        return True
    if "lora" in label and ("\u5806" in label or "\u936b" in label):
        return True
    if "lora stacker" in label or "lora stack combiner" in label:
        return True
    if "lora loader" in label and "manager" in label:
        return True
    return False


def _format_lora_syntax(loras: list[dict[str, Any]]) -> str:
    tokens: list[str] = []
    for item in loras:
        name = item.get("name")
        if not isinstance(name, str) or not name:
            continue
        strength_model = item.get("strength_model")
        strength_clip = item.get("strength_clip")
        model_text = str(strength_model if strength_model is not None else 1.0)
        if strength_clip is not None and str(strength_clip) != model_text:
            tokens.append(f"<lora:{name}:{model_text}:{strength_clip}>")
        else:
            tokens.append(f"<lora:{name}:{model_text}>")
    return " ".join(tokens)


def _dedupe_lora_manager_loras(loras: list[dict[str, Any]]) -> list[dict[str, Any]]:
    deduped: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str, bool]] = set()
    for item in loras:
        name = item.get("name")
        if not isinstance(name, str) or not name.strip():
            continue
        normalized = {
            "name": name.strip(),
            "strength_model": item.get("strength_model"),
            "strength_clip": item.get("strength_clip"),
            "enabled": item.get("enabled") is not False,
        }
        fingerprint = (
            normalized["name"],
            str(normalized["strength_model"]),
            str(normalized["strength_clip"]),
            bool(normalized["enabled"]),
        )
        if fingerprint in seen:
            continue
        seen.add(fingerprint)
        deduped.append(normalized)
    return deduped


def _parse_lora_syntax(text: str) -> list[dict[str, Any]]:
    loras: list[dict[str, Any]] = []
    for match in LORA_SYNTAX_RE.findall(text):
        model_strength = _recipe_float(match[1])
        clip_strength = _recipe_float(match[2]) if match[2] else model_strength
        loras.append(
            {
                "name": match[0].strip(),
                "strength_model": model_strength if model_strength is not None else match[1].strip(),
                "strength_clip": clip_strength if clip_strength is not None else (match[2].strip() if match[2] else model_strength),
                "enabled": True,
            }
        )
    return loras


def _parse_loras_widget(value: Any) -> list[dict[str, Any]]:
    if isinstance(value, dict) and isinstance(value.get("__value__"), list):
        value = value["__value__"]
    if not isinstance(value, list):
        return []

    loras: list[dict[str, Any]] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        if item.get("active") is False or item.get("enabled") is False:
            continue
        name = item.get("name") or item.get("lora_name") or item.get("lora")
        if not isinstance(name, str) or not name.strip():
            continue
        model_strength = _recipe_scalar(item.get("strength", item.get("strength_model", item.get("model_strength"))))
        clip_strength = _recipe_scalar(item.get("clipStrength", item.get("strength_clip", item.get("clip_strength", model_strength))))
        loras.append(
            {
                "name": name.strip(),
                "strength_model": model_strength,
                "strength_clip": clip_strength,
                "enabled": True,
            }
        )
    return loras


def _parse_lora_stack_value(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []

    loras: list[dict[str, Any]] = []
    for item in value:
        if not isinstance(item, (list, tuple)) or len(item) < 2:
            continue
        name = item[0]
        if not isinstance(name, str) or not name.strip():
            continue
        loras.append(
            {
                "name": name.strip().replace("\\", "/").rsplit("/", 1)[-1].rsplit(".", 1)[0],
                "strength_model": _recipe_scalar(item[1]),
                "strength_clip": _recipe_scalar(item[2] if len(item) > 2 else item[1]),
                "enabled": True,
            }
        )
    return loras


def _collect_lora_manager_values(
    value: Any,
    *,
    allow_stack_list: bool = False,
    parse_text_loras: bool = True,
) -> tuple[list[dict[str, Any]], list[str]]:
    loras: list[dict[str, Any]] = []
    raw_texts: list[str] = []

    if isinstance(value, str):
        if "<lora:" in value.lower():
            raw_texts.append(value.strip())
            if parse_text_loras:
                loras.extend(_parse_lora_syntax(value))
        return loras, raw_texts

    loras.extend(_parse_loras_widget(value))
    if allow_stack_list:
        loras.extend(_parse_lora_stack_value(value))

    if isinstance(value, dict):
        for key, child in value.items():
            child_loras, child_texts = _collect_lora_manager_values(
                child,
                allow_stack_list=str(key).lower() in LORA_MANAGER_STACK_KEYS,
                parse_text_loras=parse_text_loras,
            )
            loras.extend(child_loras)
            raw_texts.extend(child_texts)
    elif isinstance(value, list):
        for child in value:
            child_loras, child_texts = _collect_lora_manager_values(child, parse_text_loras=parse_text_loras)
            loras.extend(child_loras)
            raw_texts.extend(child_texts)

    return loras, raw_texts


def _collect_lora_manager_named_values(named_values: dict[str, Any]) -> tuple[list[dict[str, Any]], list[str]]:
    structured_loras: list[dict[str, Any]] = []
    fallback_loras: list[dict[str, Any]] = []
    raw_texts: list[str] = []
    has_structured_source = False

    for key, value in named_values.items():
        normalized_key = str(key).lower()
        if normalized_key in LORA_MANAGER_STRUCTURED_KEYS:
            has_structured_source = True
            node_loras, node_raw_texts = _collect_lora_manager_values(
                value,
                allow_stack_list=normalized_key in LORA_MANAGER_STACK_KEYS,
                parse_text_loras=False,
            )
            structured_loras.extend(node_loras)
            raw_texts.extend(node_raw_texts)
            continue
        if normalized_key in LORA_MANAGER_TEXT_KEYS or normalized_key in LORA_MANAGER_STACK_KEYS:
            node_loras, node_raw_texts = _collect_lora_manager_values(
                value,
                allow_stack_list=normalized_key in LORA_MANAGER_STACK_KEYS,
                parse_text_loras=True,
            )
            fallback_loras.extend(node_loras)
            raw_texts.extend(node_raw_texts)

    return (structured_loras if has_structured_source else fallback_loras), raw_texts


def _extract_lora_manager_stack(metadata: dict, prompt_data: dict[str, Any]) -> dict[str, Any]:
    detected = False
    prompt_loras: list[dict[str, Any]] = []
    prompt_raw_texts: list[str] = []

    for node in prompt_data.values():
        if not _looks_like_lora_manager_node(node):
            continue
        detected = True
        inputs = _node_inputs(node)
        node_loras, node_raw_texts = _collect_lora_manager_named_values(inputs)
        prompt_loras.extend(node_loras)
        prompt_raw_texts.extend(node_raw_texts)

    # Recover runtime randomized LoRA Manager stacks displayed via ShowText|pysssss / PreviewAny
    # connected to a Lora Randomizer / Loader / Stacker (LoraManager) node.
    if not prompt_loras:
        for node in prompt_data.values():
            if _class_type(node) not in _PASSTHROUGH_TEXT_NODE_TYPES:
                continue
            inputs = _node_inputs(node)
            linked_from_lora_manager = False
            for val in inputs.values():
                if _is_link_ref(val):
                    upstream = prompt_data.get(str(val[0]))
                    if isinstance(upstream, dict):
                        up_label = _node_label(upstream).lower()
                        if "loramanager" in up_label or "lora randomizer" in up_label or _looks_like_lora_manager_node(upstream):
                            linked_from_lora_manager = True
                            break
            if not linked_from_lora_manager:
                continue
            for key in ("text_0", "text", "string", "value", "source"):
                val = inputs.get(key)
                if isinstance(val, str) and "<lora:" in val.lower():
                    detected = True
                    prompt_loras.extend(_parse_lora_syntax(val))
                    prompt_raw_texts.append(val.strip())

    # Prefer runtime `prompt` values when LoRA Manager nodes were present in `prompt`
    # (prevents stale workflow widgets from re-enabling LoRAs that were disabled at runtime).
    workflow_loras: list[dict[str, Any]] = []
    workflow_raw_texts: list[str] = []
    if not detected:
        for node in _workflow_nodes(metadata):
            if not _looks_like_lora_manager_node(node):
                continue
            detected = True
            named_values = _workflow_widget_named_values(node)
            if named_values:
                node_loras, node_raw_texts = _collect_lora_manager_named_values(named_values)
            else:
                node_loras, node_raw_texts = _collect_lora_manager_values(node.get("widgets_values"))
            workflow_loras.extend(node_loras)
            workflow_raw_texts.extend(node_raw_texts)

    loras = prompt_loras if prompt_loras or prompt_raw_texts else workflow_loras
    raw_texts = prompt_raw_texts if prompt_raw_texts else workflow_raw_texts
    deduped = _dedupe_lora_manager_loras(loras)
    raw_stack = _format_lora_syntax(deduped) or " ".join(text for text in raw_texts if text).strip()
    return {
        "detected": detected,
        "raw_stack": raw_stack,
        "loras": deduped,
    }


def _merge_recipe_loras(base_loras: list[dict[str, Any]], extra_loras: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged = list(base_loras)
    seen = {
        (str(item.get("name", "")).strip().lower(), str(item.get("strength_model")), str(item.get("strength_clip")))
        for item in merged
    }
    for item in extra_loras:
        if item.get("enabled") is False:
            continue
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        sm = _recipe_scalar(item.get("strength_model"))
        sc = _recipe_scalar(item.get("strength_clip"))
        fp = (name.lower(), str(sm), str(sc))
        if fp in seen:
            continue
        seen.add(fp)
        merged.append({"name": name, "strength_model": sm, "strength_clip": sc})
    return merged


def extract_generation_recipe(metadata: dict) -> dict:
    prompt_data = _prompt_data(metadata)
    summary = build_prompt_summary(metadata)
    a1111 = _parse_a1111_parameters(metadata.get("parameters"))
    wf_data = _extract_from_workflow_only(metadata) if (not prompt_data and isinstance(metadata.get("workflow"), dict)) else {}

    sampler_nodes = _sampler_nodes(prompt_data) if prompt_data else []
    sampler_node, ambiguous_multi = _select_primary_sampler(sampler_nodes)
    sampler_inputs = _node_inputs(sampler_node)
    _, width, height = _size_from_prompt(prompt_data, sampler_inputs) if prompt_data else ("", None, None)

    if width is None and a1111.get("width"):
        width, height = a1111["width"], a1111["height"]
    if width is None and wf_data.get("width"):
        width, height = wf_data["width"], wf_data["height"]

    checkpoint = _extract_checkpoint(prompt_data) if prompt_data else ""
    if not checkpoint:
        checkpoint = a1111.get("checkpoint") or wf_data.get("checkpoint") or ""

    lora_manager = _extract_lora_manager_stack(metadata, prompt_data)
    loras = _extract_loras(prompt_data) if prompt_data else list(wf_data.get("loras") or [])
    if lora_manager.get("loras"):
        loras = _merge_recipe_loras(loras, lora_manager["loras"])
    elif a1111.get("loras"):
        loras = _merge_recipe_loras(loras, a1111["loras"])

    warnings = []
    if ambiguous_multi:
        warnings.append("multiple_samplers")
    if not summary["prompt_resolved"]:
        warnings.append("prompt_unresolved")

    if prompt_data:
        source_format = "comfy_prompt"
    elif a1111:
        source_format = "a1111_parameters"
    elif wf_data and (wf_data.get("positive_prompt") or wf_data.get("checkpoint") or wf_data.get("sampler") or lora_manager.get("detected")):
        source_format = "comfy_workflow"
    else:
        source_format = "unknown"

    return {
        "warnings": warnings,
        "source_format": source_format,
        "has_workflow": isinstance(metadata.get("workflow"), dict),
        "positive_prompt": summary["positive_prompt"],
        "negative_prompt": summary["negative_prompt"],
        "checkpoint": checkpoint,
        "loras": loras,
        "width": _recipe_scalar(width),
        "height": _recipe_scalar(height),
        "seed": _recipe_scalar(summary["seed"]),
        "steps": _recipe_scalar(summary["steps"]),
        "cfg": _recipe_scalar(summary["cfg"]),
        "sampler": summary["sampler"],
        "scheduler": summary["scheduler"],
        "denoise": _recipe_scalar(summary["denoise"]),
        "lora_manager": lora_manager,
    }
