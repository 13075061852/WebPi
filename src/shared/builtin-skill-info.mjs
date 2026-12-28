// Presentation and search metadata stay out of the model's context. Skill
// discovery uses the description in each SKILL.md, including after reloads.
/** @typedef {{category:string, requires:string, summary:string, keywords:string, example:string, tip:string}} SkillInfo */
/** @type {Readonly<Record<string, SkillInfo>>} */
export const builtinSkillInfo = Object.freeze({
  'halo-word': {
    category: '文档处理', requires: '无需安装 Office',
    summary: '编写或修改可编辑的 Word 文档，统一标题、表格、图片和页码。',
    keywords: 'word docx 文档 报告 合同 方案 排版 模板 页眉 页脚 目录 编号',
    example: '把这份会议纪要整理成 Word 报告，保留原文中的负责人和截止日期。',
    tip: '需要还原已有版式时，附上原始 DOCX 或公司模板。',
  },
  'halo-excel': {
    category: '文档处理', requires: '无需安装 Office',
    summary: '整理 Excel 工作簿，制作预算和汇总表，检查公式与数据。',
    keywords: 'excel xlsx 表格 数据分析 工作表 公式 对账 冻结 筛选 验证 打印 数据整理 预算表',
    example: '按月份汇总这份销售表，标记重复订单，用公式计算合计并核对原始总额。',
    tip: '可以指定工作表、关键列和统计口径。公式缓存检查不会代替 Excel 重算。',
  },
  'halo-powerpoint': {
    category: '文档处理', requires: '无需安装 Office',
    summary: '把材料整理成可编辑的演示文稿，编排图表、图片和每页重点。',
    keywords: 'powerpoint ppt pptx 演示 幻灯片 路演 汇报 提案 教学 母版 表格',
    example: '根据这份产品资料做一份面向采购商的 PPT，保留可编辑的规格对比表。',
    tip: '说明汇报对象和时长，有品牌模板时一起提供。',
  },
  'halo-pdf': {
    category: '文档处理', requires: '内置 PDF 工具',
    summary: '制作、合并或拆分 PDF，提取文字并检查页面排版。',
    keywords: 'pdf 合并 拆分 提取 打印 分页 渲染 表单 转换',
    example: '提取这份 PDF 的第 3 到 8 页，另存为新文件并核对页数。',
    tip: '扫描件可能没有文本层。从 Word、Excel 或 PPT 转成 PDF 需要本机 Office。',
  },
  'halo-imagegen': {
    category: '图片与视频', requires: '需登录 OpenAI Codex',
    summary: '根据文字生成图片，或用参考图修改背景、构图和画面细节。',
    keywords: '图片 生成 生图 修图 改图 海报 插画 透明背景 image 透明底 背景 画幅 参考图',
    example: '用这张产品照制作方形主图，保留产品外形和标识，背景换成浅灰色。',
    tip: '生成和编辑会使用 Codex 额度。只想写提示词时可明确说明“不要生成图片”。',
  },
  'halo-video-prompt': {
    category: '图片与视频', requires: '使用当前模型',
    summary: '把简短创意写成视频分镜，按需补充动作、镜头和光影。',
    keywords: '视频 提示词 脚本 分镜 镜头 prompt 节奏',
    example: '把“雨后街道的咖啡店”写成 8 秒视频分镜，只给提示词，不生成视频。',
    tip: '已有完整脚本默认保留。实际生成视频需要另行确认参数。',
  },
  'halo-video-subtitles': {
    category: '图片与视频', requires: '压制需 FFmpeg',
    summary: '为已有视频制作中文字幕，导出 SRT 文件或带字幕的视频。',
    keywords: '视频 字幕 翻译 转写 听写 srt mp4 ffmpeg 识别 抽帧 续接',
    example: '根据这段视频和讲稿制作中文字幕，先给我 SRT 文件，不压制视频。',
    tip: '有时间轴或文稿时优先提供。自动识别可能需要下载本地模型。',
  },
  'halo-ui-design': {
    category: '开发与验证', requires: '使用当前模型',
    summary: '设计网页和应用界面，优化布局、配色、动效与窄屏适配。',
    keywords: '界面 网页 设计 网站 前端 ui ux 视觉 美化 响应式',
    example: '保留当前网站的品牌配色，优化产品页的移动端布局和按钮层次。',
    tip: '可附参考图，并说明哪些组件、文案和交互要保留。',
  },
  'halo-project-debug': {
    category: '开发与验证', requires: '使用当前项目',
    summary: '复现报错、定位原因，按要求修复并验证相邻功能。',
    keywords: '调试 排错 报错 故障 修复 诊断 回归 测试 bug debug',
    example: '切换项目后偶尔显示上一个项目的数据，请复现并修复，再验证快速连续切换。',
    tip: '提供触发步骤、报错和预期行为。也可以指定只排查原因、不改代码。',
  },
  'halo-preview-test': {
    category: '开发与验证', requires: '需要可见的网页预览',
    summary: '在真实预览里操作网页或试玩小游戏，检查交互是否符合预期。',
    keywords: '网页 预览 测试 验收 试玩 点击 小游戏 浏览器 表单 交互 preview',
    example: '在当前预览里测试搜索和翻页，检查返回上一页后筛选条件是否保留。',
    tip: '画面检查需要支持视觉的模型。可指定只测试到提交前，避免写入真实数据。',
  },
});

/** @param {string} name */
export function skillInfo(name) {
  return Object.hasOwn(builtinSkillInfo, name) ? builtinSkillInfo[name] : undefined;
}

/** @param {{name:string, description?:string, title?:string}} skill @param {string} query */
export function matchesSkillQuery(skill, query) {
  const plain = query.normalize('NFKC').trim().toLowerCase().replace(/^\/?skill:/, '');
  const info = skillInfo(skill.name);
  const fields = [skill.name, skill.title, skill.description, info?.keywords, info?.category, info?.summary, info?.requires];
  const haystack = fields.join(' ').normalize('NFKC').toLowerCase();
  return plain.split(/\s+/).every(term => haystack.includes(term));
}
