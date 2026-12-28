import fs from 'node:fs';
let catalog;
const library = () => catalog ||= JSON.parse(fs.readFileSync(new URL('../../assets/icons/lucide.json', import.meta.url), 'utf8'));

export function iconLibraryTool() {
  return {
    name: 'icon_library', label: 'SVG 图标库',
    description: '离线 Lucide。query 英文搜索，names 按已知名称取 SVG 和授权。',
    parameters: { type: 'object', properties: {
      query: { type: 'string', description: '名称或标签，最多返回 40 项' },
      names: { type: 'array', items: { type: 'string' }, maxItems: 12 },
    } },
    execute: async (_id, args, signal) => {
      if (signal?.aborted) throw Error('已取消');
      const data = library();
      let result;
      if (args.names !== undefined) {
        if (!Array.isArray(args.names) || !args.names.length || args.names.length > 12) throw Error('每次请选择 1–12 个图标');
        const icons = args.names.map(name => {
          if (typeof name !== 'string' || !Object.hasOwn(data.icons, name)) throw Error('未知图标：' + String(name));
          return { name, svg: data.icons[name] };
        });
        result = { library: 'Lucide', version: data.version, icons,
          license: fs.readFileSync(new URL('../../assets/icons/LICENSE', import.meta.url), 'utf8'),
          usage: 'HTML 内联，组件按需导入。装饰图标用 aria-hidden，图标按钮用 aria-label。保留授权。' };
      } else {
        const words = String(args.query || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
        const names = Object.keys(data.icons).filter(name => words.every(word =>
          [name, ...(data.tags[name] || [])].some(value => value.toLowerCase().includes(word))));
        result = { library: 'Lucide', version: data.version, total: names.length, names: names.slice(0, 40),
          next: '用 names 获取 SVG。' };
      }
      return { content: [{ type: 'text', text: JSON.stringify(result) }], details: { library: 'Lucide' } };
    },
  };
}
