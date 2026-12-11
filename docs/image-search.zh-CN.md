# 以图搜图（1.6.0 起）

图库搜索框旁的「以图搜图」支持选图、拖入和 Ctrl/⌘+V；在图库空白处直接粘贴图片也会打开。用于从社交平台保存的旧图找回本机原图，搜索全部已启用图源，不继承当前文件夹、图版、日期、分类或颜色筛选。

结果区显示缩略图、文件名、完整路径及匹配分。点击缩略图查看详情，关闭详情后返回保留的搜索会话；「复制完整路径」可在本机文件管理器中使用；「定位文件夹」进入真实父目录和目标分页，滚动高亮原图，目录中其他图片仍可见；可返回原浏览范围及搜图结果。旧后端回退文件名定位。不会直接启动操作系统文件管理器。相同内容的不同文件分别显示，身份、笔记和图版不合并。

首次搜索会后台分批建立全库指纹，进度显示在搜索面板和既有状态中心。先显示已有索引的匹配，任务结束后自动重新搜索。关闭搜索面板会取消请求和轮询，后台共用的索引任务继续；再次打开可重用已完成的指纹。1.7.0 会在工作流完成后自动同步，新增或修改图片入索引后，搜索面板返回时重新验证结果。大图库首次索引需要读取原图，耗时取决于文件数量、分辨率和 SSD；搜索不会占用普通查询的两个线程。

参考图片只在内存中处理，不写入图库或磁盘，不发送外网。一次一张，最大 20 MiB；使用 Pillow 现有像素限额与解码保护。前端预览的对象 URL 在更换参考图或关闭面板后释放。

## 匹配范围

- 文件 SHA-256 一致显示「文件完全相同」。剪贴板和平台通常会移除元数据或重新编码，所以原图的粘贴副本可能显示为视觉匹配。
- 视觉匹配结合 EXIF 方向校正后的低频感知哈希、差异哈希、低分辨率颜色布局与宽高比，支持常见压缩和缩放。未引入模型、GPU、向量库或新 Python 依赖。
- 默认分数门槛 70；「扩大匹配范围」降至 55，最多返回 50 条候选。匹配分仅供排序，不是相同图片的概率。大幅裁剪、截图边框、拼图、遮挡、明显调色可能漏检；当前不提供语义或局部特征匹配。未命中不代表图库一定没有原图。
- 首轮匹配测试使用程序生成图像，覆盖 JPEG 压缩、缩放、小水印和 EXIF 方向。尚未用用户真实社交平台历史图片评估召回率。

## 后端契约

`POST /universal_gallery/api/images/search-by-image?minimum=70`：同源保护；multipart 仅一个名为 `image` 的文件；参数整数范围 55–95。最多两个同时接收/处理的搜索请求，饱和返回 503 与 Retry-After。参考图不会进入导入事务，不接受 URL 或任意路径。

返回 `matches`、`indexed`、`total`、`pending`、`failed`；有未处理资源时返回 `job`。每条匹配包括 `image`（兼容 ImageRecord 和 asset_id）、`score`、`match_type`（exact/similar）、`full_path`。候选路径再次经过图源安全解析，物理大小和纳秒修改时间不匹配的候选不会返回。已损坏的库图片仍可浏览；如果文件哈希可读，可参与完全相同文件匹配。

全库任务是既有公开 `fingerprint_assets`，payload 仅 `{ "whole_library": true }`，不允许与范围参数混用。任务使用 keyset 分批遍历全部图片，支持去重、重启、检查点取消及既有重试；普通范围预热保持原有上限。指纹版本升至 3，SQLite 派生 schema 升至 10，用户 JSON 与权威目录库格式不变。重建指纹不改变资源 ID。

验证：`python -m pytest tests/test_image_search.py -q`、前端 `ImageSearchModal.test.tsx`，以及对隔离示例运行 `python scripts/browser_image_search.py http://127.0.0.1:8196`。浏览器用例覆盖真实剪贴板、压缩图、路径复制、目录定位、移动视口、零导入请求与零 JS 错误。

2026-10-15 本机验证：后端完整测试 151 通过（含新增 7 项），前端完整测试 214 通过（含新增 5 项）；typecheck、lint、i18n（925 keys）、compileall、安全审计（0 漏洞）、生产构建、26 条 dist 引用审计与 1.6.0 版本检查通过，LoRA 桥接 11 项通过。隔离浏览器的以图搜图用例和已有桌面/手机图库 smoke 均通过。新增并发用例把两个检索排名任务同时阻塞，确认普通列表请求在解除阻塞前完成。没有运行真实用户图库的召回率或首次全库索引基准，也未部署到用户真实 ComfyUI；发布流程与验证见 [版本记录](VALIDATION-1.6.0.md)。

## 2.0.0 双引擎升级（NumPy 感知哈希 + 可选本地语义向量检索）

- **NumPy 加速与变体召回**：`py/gallery/image_search.py` 对 DCT 感知哈希与 2048 条分块匹配引入 NumPy 向量化加速（无 NumPy 环境保持纯 Python 回退），继续兼容既有 `search_descriptor` 字段而无需强制全库重扫；查询侧自动补充**水平镜像翻转**（`visual_mirrored`）与 **84% 中心裁切**（`visual_cropped`）变体比对。
- **可选本地离线语义向量检索**：`py/gallery/semantic_search.py` 自动扫描 ComfyUI `models/clip_vision`、`UNIVERSAL_EXTRACTOR_CLIP_VISION_DIRS` 与 `UNIVERSAL_EXTRACTOR_SEMANTIC_MODEL`，按本机已安装运行时加载 `.onnx`（`onnxruntime`）、`.safetensors`/`.pt`/`.bin`（`comfy.clip_vision`）或本地 `transformers` 模型目录（强制 `local_files_only=True`，不联网下载）；向量以 `float16` BLOB 存入 SQLite `gallery_image_embeddings` 表。
- **扩展接口与后台任务**：
  - `GET /universal_gallery/api/images/search-status`（支持 `?refresh=1` 重新扫描本地模型目录）：返回视觉指纹与语义引擎的可用状态与索引进度；
  - `POST /universal_gallery/api/images/search-by-image?mode=visual|hybrid|semantic`：支持上传文件或传入 JSON `{"relative_path": "..."}` 以图库内现有图片直接搜相似图（自动排除自身，保留路径安全校验）；未配置本地模型时 `hybrid` 自动回退至视觉指纹引擎；
  - 新增公开后台任务 `semantic_index`（通过 `POST /universal_gallery/api/jobs` 或弹窗侧边卡片手动触发）。
- **详情页联动**：图片详情右侧栏新增「搜索相似图」，点击可带当前图片直达双引擎以图搜图面板。
