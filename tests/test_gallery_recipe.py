from __future__ import annotations

from py.gallery.recipe import build_prompt_summary, extract_generation_recipe


def comfy_prompt_metadata() -> dict:
    return {
        "workflow": {"nodes": []},
        "prompt": {
            "1": {"class_type": "CLIPTextEncode", "inputs": {"text": "best quality"}},
            "2": {"class_type": "CLIPTextEncode", "inputs": {"text": "low quality"}},
            "3": {"class_type": "EmptyLatentImage", "inputs": {"width": 832, "height": 1216}},
            "4": {
                "class_type": "KSampler",
                "inputs": {
                    "seed": 123,
                    "steps": 28,
                    "cfg": 6.5,
                    "sampler_name": "dpmpp_2m",
                    "scheduler": "karras",
                    "denoise": 0.8,
                    "positive": ["1", 0],
                    "negative": ["2", 0],
                    "latent_image": ["3", 0],
                },
            },
            "5": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "model.safetensors"}},
            "6": {
                "class_type": "LoraLoader",
                "inputs": {
                    "lora_name": "style.safetensors",
                    "strength_model": 0.75,
                    "strength_clip": 0.65,
                },
            },
        },
    }


def test_prompt_summary_is_kept_compatible():
    summary = build_prompt_summary(comfy_prompt_metadata())

    assert summary["positive_prompt"] == "best quality"
    assert summary["negative_prompt"] == "low quality"
    assert summary["size"] == "832x1216"
    assert summary["seed"] == 123
    assert summary["sampler"] == "dpmpp_2m"


def test_generation_recipe_extracts_lora_ready_fields():
    recipe = extract_generation_recipe(comfy_prompt_metadata())

    assert recipe == {
        "warnings": [],
        "source_format": "comfy_prompt",
        "has_workflow": True,
        "positive_prompt": "best quality",
        "negative_prompt": "low quality",
        "checkpoint": "model.safetensors",
        "loras": [{"name": "style.safetensors", "strength_model": 0.75, "strength_clip": 0.65}],
        "width": 832,
        "height": 1216,
        "seed": 123,
        "steps": 28,
        "cfg": 6.5,
        "sampler": "dpmpp_2m",
        "scheduler": "karras",
        "denoise": 0.8,
        "lora_manager": {"detected": False, "raw_stack": "", "loras": []},
    }


def test_generation_recipe_fails_softly_without_comfy_prompt():
    recipe = extract_generation_recipe({"prompt": "flat prompt"})

    assert recipe["source_format"] == "unknown"
    assert recipe["loras"] == []
    assert recipe["checkpoint"] == ""
    assert recipe["lora_manager"] == {"detected": False, "raw_stack": "", "loras": []}


def test_generation_recipe_extracts_lora_manager_stack_from_prompt():
    metadata = comfy_prompt_metadata()
    metadata["prompt"]["7"] = {
        "class_type": "Lora Loader (LoraManager)",
        "inputs": {
            "loras": {
                "__value__": [
                    {"name": "anime-highres-aesthetic-boost", "strength": 1, "clipStrength": 0.8, "active": True},
                    {"name": "disabled-style", "strength": 0.5, "active": False},
                ]
            },
            "text": "<lora:lineart-control:0.35>",
        },
    }

    recipe = extract_generation_recipe(metadata)

    assert recipe["lora_manager"] == {
        "detected": True,
        "raw_stack": "<lora:anime-highres-aesthetic-boost:1:0.8>",
        "loras": [
            {"name": "anime-highres-aesthetic-boost", "strength_model": 1, "strength_clip": 0.8, "enabled": True},
        ],
    }


def test_generation_recipe_extracts_lora_manager_stack_from_workflow_widgets():
    metadata = comfy_prompt_metadata()
    metadata["workflow"] = {
        "nodes": [
            {
                "type": "Lora Loader (LoraManager)",
                "title": "Lora Loader (LoraManager)",
                "properties": {
                    "__lm_widget_ids": ["__lm_autocomplete_meta_text", "text", "loras"],
                },
                "widgets_values": [
                    {"version": 1, "textWidgetName": "text"},
                    "<lora:text-only-should-not-win:0.75>",
                    {
                        "__value__": [
                            {"name": "anima_p3_rdbt_v0.29.b.122", "strength": "0.30", "clipStrength": "0.25"},
                            {"name": "inactive-style", "strength": "0.70", "active": False},
                        ],
                    }
                ],
            }
        ]
    }

    recipe = extract_generation_recipe(metadata)

    assert recipe["lora_manager"]["detected"] is True
    assert recipe["lora_manager"]["raw_stack"] == "<lora:anima_p3_rdbt_v0.29.b.122:0.30:0.25>"
    assert recipe["lora_manager"]["loras"] == [
        {
            "name": "anima_p3_rdbt_v0.29.b.122",
            "strength_model": "0.30",
            "strength_clip": "0.25",
            "enabled": True,
        }
    ]


def test_generation_recipe_does_not_fall_back_to_text_when_structured_loras_are_inactive():
    metadata = comfy_prompt_metadata()
    metadata["prompt"]["7"] = {
        "class_type": "Lora Loader (LoraManager)",
        "inputs": {
            "loras": {
                "__value__": [
                    {"name": "grey-style", "strength": 0.5, "active": False},
                ]
            },
            "text": "<lora:grey-style:0.5>",
        },
    }

    recipe = extract_generation_recipe(metadata)

    assert recipe["lora_manager"] == {
        "detected": True,
        "raw_stack": "<lora:grey-style:0.5>",
        "loras": [],
    }


def test_generation_recipe_does_not_treat_generic_workflow_widget_lists_as_loras():
    metadata = comfy_prompt_metadata()
    metadata["workflow"] = {
        "nodes": [
            {
                "type": "Lora Loader (LoraManager)",
                "title": "Lora Loader (LoraManager)",
                "widgets_values": [
                    ["images", ""],
                    ["filename_prefix", "ComfyUI"],
                    ["file_format", "png"],
                    {
                        "__value__": [
                            {"name": "real-style", "strength": 0.45, "clipStrength": 0.35},
                        ],
                    },
                ],
                "inputs": [
                    {"label": "images", "name": "images", "type": "IMAGE", "link": 203},
                    {"label": "filename_prefix", "name": "filename_prefix", "type": "STRING"},
                    {"label": "file_format", "name": "file_format", "type": "COMBO"},
                ],
            }
        ]
    }

    recipe = extract_generation_recipe(metadata)

    assert recipe["lora_manager"]["loras"] == [
        {
            "name": "real-style",
            "strength_model": 0.45,
            "strength_clip": 0.35,
            "enabled": True,
        }
    ]
    assert "images" not in recipe["lora_manager"]["raw_stack"]


def test_moss_subgraph_prompt_and_sampler_custom_with_facedetailer():
    metadata = {
        "prompt": {
            "59": {
                "class_type": "FaceDetailer",
                "inputs": {
                    "steps": 20,
                    "cfg": 4.0,
                    "sampler_name": "euler",
                    "scheduler": "beta",
                    "seed": 111,
                    "positive": ["18:35", 0],
                    "negative": ["18:5", 0],
                },
            },
            "18:1": {"class_type": "UNETLoader", "inputs": {"unet_name": "moss_image_base_int8_convrot.safetensors"}},
            "18:5": {"class_type": "CLIPTextEncode", "inputs": {"text": "blurry, deformed"}},
            "18:6": {"class_type": "EmptyFlux2LatentImage", "inputs": {"width": ["19", 0], "height": ["19", 1]}},
            "18:7": {
                "class_type": "SamplerCustom",
                "inputs": {
                    "cfg": 5.0,
                    "noise_seed": 667997096367336,
                    "sampler": ["18:46", 0],
                    "sigmas": ["18:39", 0],
                    "positive": ["18:35", 0],
                    "negative": ["18:5", 0],
                    "latent_image": ["18:6", 0],
                },
            },
            "18:13": {"class_type": "PreviewAny", "inputs": {"source": ["18:16", 0]}},
            "18:16": {"class_type": "ComfySwitchNode", "inputs": {"switch": False, "on_false": ["18:17", 0], "on_true": ["18:11", 0]}},
            "18:17": {"class_type": "PrimitiveStringMultiline", "inputs": {"value": "Chinese xianxia character portrait"}},
            "18:34": {
                "class_type": "Lora Loader (LoraManager)",
                "inputs": {
                    "text": "<lora:mento_tag_lora_raw:0.60> <lora:vihua-style-v1-comfy:0.85>",
                    "loras": [
                        {"name": "mento_tag_lora_raw", "strength": 0.6, "clipStrength": 0.6, "active": False},
                        {"name": "vihua-style-v1-comfy", "strength": 0.85, "clipStrength": 0.85, "active": True},
                    ],
                },
            },
            "18:35": {
                "class_type": "Prompt (LoraManager)",
                "inputs": {"text": ["18:13", 0], "trigger_words": ["18:34", 2]},
            },
            "18:39": {"class_type": "KaloscopeMOSSSigmas", "inputs": {"steps": 50, "shift": 5.0}},
            "18:46": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        },
        "workflow": {"nodes": [], "definitions": {"subgraphs": []}},
    }

    recipe = extract_generation_recipe(metadata)

    assert recipe["warnings"] == []
    assert recipe["positive_prompt"] == "Chinese xianxia character portrait"
    assert recipe["negative_prompt"] == "blurry, deformed"
    assert recipe["checkpoint"] == "moss_image_base_int8_convrot.safetensors"
    assert recipe["steps"] == 50
    assert recipe["cfg"] == 5.0
    assert recipe["sampler"] == "euler"
    assert recipe["seed"] == 667997096367336
    assert recipe["width"] is None and recipe["height"] is None
    assert recipe["lora_manager"]["detected"] is True
    assert recipe["lora_manager"]["loras"] == [
        {"name": "vihua-style-v1-comfy", "strength_model": 0.85, "strength_clip": 0.85, "enabled": True}
    ]
    assert recipe["loras"] == [
        {"name": "vihua-style-v1-comfy", "strength_model": 0.85, "strength_clip": 0.85}
    ]


def test_anima_workflow_only_extracts_full_prompt_checkpoint_sampler_and_loras():
    metadata = {
        "workflow": {
            "nodes": [
                {
                    "id": 44,
                    "mode": 0,
                    "type": "UNETLoader",
                    "inputs": [{"name": "unet_name", "widget": {"name": "unet_name"}, "link": None}],
                    "widgets_values": ["anima_baseV10.safetensors", "default"],
                },
                {
                    "id": 146,
                    "mode": 0,
                    "type": "Lora Loader (LoraManager)",
                    "title": "1️⃣Lora堆（默认）",
                    "inputs": [{"name": "text", "widget": {"name": "text"}, "link": None}],
                    "widgets_values": [
                        {"version": 1, "textWidgetName": "text"},
                        "<lora:MYS:0.50> <lora:me1c1er_anima1.0_v0.1:0.40>",
                        [
                            {"name": "MYS", "strength": "0.50", "clipStrength": "0.50", "active": True},
                            {"name": "me1c1er_anima1.0_v0.1", "strength": "0.40", "clipStrength": "0.40", "active": True},
                        ],
                    ],
                },
                {
                    "id": 79,
                    "mode": 0,
                    "type": "JoinStringMulti",
                    "inputs": [
                        {"name": "string_1", "link": 10},
                        {"name": "string_2", "link": 11},
                        {"name": "inputcount", "widget": {"name": "inputcount"}, "link": None},
                        {"name": "delimiter", "widget": {"name": "delimiter"}, "link": None},
                    ],
                    "widgets_values": [2, " ", False, None],
                },
                {
                    "id": 75,
                    "mode": 0,
                    "type": "ShowText|pysssss",
                    "inputs": [{"name": "text", "link": 12}],
                    "widgets_values": [["@me1c1er, cute catgirl portrait, masterpiece"]],
                },
                {
                    "id": 81,
                    "mode": 0,
                    "type": "CLIPTextEncode",
                    "inputs": [{"name": "text", "link": 13}],
                    "widgets_values": [""],
                },
                {
                    "id": 82,
                    "mode": 0,
                    "type": "CLIPTextEncode",
                    "inputs": [{"name": "text", "widget": {"name": "text"}, "link": None}],
                    "widgets_values": ["worst quality, lowres"],
                },
                {
                    "id": 5193,
                    "mode": 0,
                    "type": "KSampler",
                    "inputs": [
                        {"name": "positive", "link": 14},
                        {"name": "negative", "link": 15},
                        {"name": "seed", "widget": {"name": "seed"}, "link": None},
                        {"name": "steps", "widget": {"name": "steps"}, "link": None},
                        {"name": "cfg", "widget": {"name": "cfg"}, "link": None},
                        {"name": "sampler_name", "widget": {"name": "sampler_name"}, "link": None},
                        {"name": "scheduler", "widget": {"name": "scheduler"}, "link": None},
                        {"name": "denoise", "widget": {"name": "denoise"}, "link": None},
                    ],
                    "widgets_values": [71007857180493, "randomize", 30, 4.5, "er_sde", "simple", 1],
                },
                {
                    "id": 5183,
                    "mode": 0,
                    "type": "KSampler (Efficient)",
                    "inputs": [
                        {"name": "seed", "widget": {"name": "seed"}, "link": None},
                        {"name": "steps", "widget": {"name": "steps"}, "link": None},
                        {"name": "cfg", "widget": {"name": "cfg"}, "link": None},
                        {"name": "sampler_name", "widget": {"name": "sampler_name"}, "link": None},
                        {"name": "scheduler", "widget": {"name": "scheduler"}, "link": None},
                        {"name": "denoise", "widget": {"name": "denoise"}, "link": None},
                    ],
                    "widgets_values": [71007857180493, None, 8, 4, "er_sde", "simple", 0.2],
                },
                {
                    "id": 143,
                    "mode": 4,
                    "type": "FaceDetailer",
                    "inputs": [],
                    "widgets_values": [1024, True, 1024, 999, "randomize", 12, 3, "er_sde", "simple", 0.2],
                },
            ],
            "links": [
                [12, 79, 0, 75, 0, "STRING"],
                [13, 79, 0, 81, 1, "STRING"],
                [14, 81, 0, 5193, 1, "CONDITIONING"],
                [15, 82, 0, 5193, 2, "CONDITIONING"],
            ],
        }
    }

    recipe = extract_generation_recipe(metadata)

    assert recipe["source_format"] == "comfy_workflow"
    assert recipe["warnings"] == []
    assert recipe["positive_prompt"] == "@me1c1er, cute catgirl portrait, masterpiece"
    assert recipe["negative_prompt"] == "worst quality, lowres"
    assert recipe["checkpoint"] == "anima_baseV10.safetensors"
    assert recipe["steps"] == 30
    assert recipe["cfg"] == 4.5
    assert recipe["sampler"] == "er_sde"
    assert recipe["scheduler"] == "simple"
    assert recipe["seed"] == 71007857180493
    assert recipe["lora_manager"]["detected"] is True
    assert len(recipe["lora_manager"]["loras"]) == 2
    assert len(recipe["loras"]) == 2


def test_a1111_parameters_fallback_parses_prompt_and_fields():
    metadata = {
        "parameters": (
            "masterpiece, 1girl, <lora:style_a:0.75>\n"
            "Negative prompt: worst quality, lowres\n"
            "Steps: 28, Sampler: Euler a, Schedule type: Beta, CFG scale: 5.5, Seed: 424242, Size: 832x1216, Model: anima_baseV10"
        )
    }

    recipe = extract_generation_recipe(metadata)

    assert recipe["source_format"] == "a1111_parameters"
    assert recipe["positive_prompt"] == "masterpiece, 1girl, <lora:style_a:0.75>"
    assert recipe["negative_prompt"] == "worst quality, lowres"
    assert recipe["steps"] == 28
    assert recipe["sampler"] == "Euler a"
    assert recipe["scheduler"] == "Beta"
    assert recipe["cfg"] == 5.5
    assert recipe["seed"] == 424242
    assert recipe["width"] == 832 and recipe["height"] == 1216
    assert recipe["checkpoint"] == "anima_baseV10"
    assert recipe["loras"] == [{"name": "style_a", "strength_model": 0.75, "strength_clip": 0.75}]


def test_anima_randomizer_prompt_and_showtext_lora_extraction():
    metadata = {
        "prompt": {
            "5251": {"class_type": "CLIPTextEncode", "inputs": {"text": ["5252", 0], "clip": ["5271", 1]}},
            "5252": {"class_type": "JoinStringMulti", "inputs": {"inputcount": 2, "delimiter": " ", "string_1": ["5261", 0]}},
            "5253": {"class_type": "ResolutionPreset", "inputs": {"resolution_json": '{"version":1,"width":832,"height":1216}'}},
            "5254": {"class_type": "CLIPTextEncode", "inputs": {"text": "worst quality, lowres", "clip": ["5271", 1]}},
            "5257": {
                "class_type": "KSampler",
                "inputs": {
                    "seed": 728862403605026,
                    "steps": 25,
                    "cfg": 4.5,
                    "sampler_name": "er_sde",
                    "scheduler": "simple",
                    "denoise": 1.0,
                    "model": ["5271", 0],
                    "positive": ["5251", 0],
                    "negative": ["5254", 0],
                    "latent_image": ["5249:5174", 0],
                },
            },
            "5261": {"class_type": "StringConstantMultiline", "inputs": {"string": "pink-themed cute catgirl portrait, 1girl"}},
            "5264": {"class_type": "UNETLoader", "inputs": {"unet_name": "anima_baseV10.safetensors"}},
            "5266": {"class_type": "Lora Randomizer (LoraManager)", "inputs": {"randomizer_config": {"count_min": 3}}},
            "5271": {"class_type": "CR Apply LoRA Stack", "inputs": {"model": ["5264", 0], "clip": ["5273", 0], "lora_stack": ["5266", 0]}},
            "5274": {
                "class_type": "ShowText|pysssss",
                "inputs": {
                    "text_0": "<lora:anima 画风/miv4t:0.21> <lora:anima 画风/me1c1er:0.52>",
                    "text": ["5266", 1],
                },
            },
            "5249:5173": {"class_type": "EmptySD3LatentImage", "inputs": {"width": ["5253", 0], "height": ["5253", 1], "batch_size": 1}},
            "5249:5174": {"class_type": "easy ifElse", "inputs": {"boolean": True, "on_true": ["5249:5173", 0], "on_false": ["5249:5172", 0]}},
        }
    }

    recipe = extract_generation_recipe(metadata)

    assert recipe["warnings"] == []
    assert recipe["positive_prompt"] == "pink-themed cute catgirl portrait, 1girl"
    assert recipe["negative_prompt"] == "worst quality, lowres"
    assert recipe["checkpoint"] == "anima_baseV10.safetensors"
    assert recipe["width"] == 832 and recipe["height"] == 1216
    assert recipe["lora_manager"]["detected"] is True
    assert [item["name"] for item in recipe["lora_manager"]["loras"]] == ["anima 画风/miv4t", "anima 画风/me1c1er"]
    assert [item["strength_model"] for item in recipe["loras"]] == [0.21, 0.52]
