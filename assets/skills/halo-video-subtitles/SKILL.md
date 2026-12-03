---
name: halo-video-subtitles
description: 轻量地为已有视频配中文字幕、翻译SRT并导出硬字幕MP4。优先已有字幕和可确认免费的识别服务，否则用约60MB本地量化模型；不自动安装Python、大模型或付费服务。支持中断续接与校对。
---

# 视频中文字幕

默认简体中文、底部白字黑边、保留原声与分辨率，交付硬字幕 MP4 与 SRT。当前用户选择硬字幕，不为加速擅改软字幕。使用当前对话模型翻译校对；不另装翻译插件、不索取额外翻译 API Key。

## 先选最轻的可用路径

1. 用户确认的文稿/现成 SRT 优先；有内嵌文本字幕先提取复用。画面位图字幕不是文本轨；抽帧后再判断。文件不存在时请重传，不编造转录。
2. 无字幕时，只有**已有可用账号、用户确认免费计划、额度足够且同意音频上传**才使用现成在线识别工具。不自动启用付费后备、试用后扣费或创建新账号。
3. 无可确认免费的在线能力时，用本地 `whisper.cpp` CPU + `base Q5_1`（多语言模型约 59.7 MB、CPU 程序约 10 MB，不需要 Python/venv/CUDA）。新机仅在确实需要识别时运行 `scripts/setup-local.ps1 -FFmpeg <已有FFmpeg路径>`；Windows x64 之外使用对应平台已有 `whisper-cli`。
4. 小模型不保证达到大模型准确率。回听专名、数字、否定和低置信度片段，用画面/上下文建立小词库再校对；疑难片段如实汇报，由用户决定是否升级模型。

免费额度、模型来源和限制见 [references/runtime.md](references/runtime.md)。所有操作保持原片，默认单线程低负载，不并行编码。

## 使用内置 `video_subtitles` 工具

优先直接调用内置 `video_subtitles` 工具（自动处理安装版 `app.asar.unpacked` 与含空格/中文路径，无需手工拼接 `node subtitle.cjs`）：

1. `video_subtitles({ action: "status" })` — 检查 FFmpeg、whisper-cli 与模型就绪状态。
2. `video_subtitles({ action: "inspect", input: VIDEO })` — 检查视频时长、分辨率、音轨、内嵌字幕轨和 HDR。
3. `video_subtitles({ action: "transcribe", input: VIDEO, output: "WORK/project.json", language: "en" })` — 生成含时间戳与置信度的原文 JSON（语言未知时省略 `language`；已有 SRT 跳过）。
4. 由当前智能体通读原文、结合词库逐句校对并写入 `target`（通常 1–2 行、每行约 16–24 个汉字，保留比较关系、语气和专名，听不清处标注待复核）：
   `{"cues":[{"id":1,"start":0,"end":3,"source":"Corrected source.","target":"校对后的中文字幕。"}]}`
5. `video_subtitles({ action: "make_srt", project: "WORK/project.json", output: "WORK/中文字幕.srt" })` — 校验时间轴与重叠并生成 SRT。
6. `video_subtitles({ action: "render", input: VIDEO, srt: "WORK/中文字幕.srt", output: "output/中文字幕.mp4" })` — 烧录硬字幕并验证音视频完整解码（成功后底部交付卡片自动呈现成品）。
7. `video_subtitles({ action: "frames", input: "output/中文字幕.mp4", reference: VIDEO, dir: "WORK/检查", at: "1,42,90" })` — 在实际有字幕的时刻抽帧（覆盖开头、密集段、专名与结尾，不超过片长），再用 `read` 视觉核对字体、裁切与遮挡。

## 验收与目录规范

- 自动检查仅证明媒体完整，不证明翻译正确；必须实际读取抽帧并结合原声核对同步与含义。HDR 需明确兼容方案，不直接压为默认 8bit。
- 中间文件与日志放独立 `WORK` 临时目录，最终目录只保留约定成品 MP4 与 SRT；中断优先复用已有文稿/字幕，不删除原片与已有成品。
