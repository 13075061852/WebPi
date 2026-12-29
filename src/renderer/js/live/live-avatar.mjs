import { allLiveVoices } from '../../../shared/live-voices.mjs';

// Keep individual portraits stable when new voices are inserted into a catalog.
const tiles = [
  'longxiaochun_v3', 'longanling_v3', 'longyingjing_v3', 'longanya_v3',
  'longwan_v3', 'longanrou_v3', 'longhua_v3', 'loongkyong_v3',
  'longanzhi_v3', 'longsanshu_v3', 'longcheng_v3', 'longze_v3',
  'loongabby_v3', 'loongdavid_v3', 'loongemily_v3', 'loongeric_v3',
  'longjiayi_v3', 'longjiaxin_v3', 'longanyue_v3', 'loongtomoka_v3',
  'loongriko_v3', 'longtian_v3', 'longanhuan_v3.1', 'longanlingxin_v3.1',
  'longanfengyue_v3.1', 'xunanchuan_v3.1', 'Chinese (Mandarin)_Warm_Bestie', 'Chinese (Mandarin)_Gentleman',
  'English_Trustworthy_Man', 'Cantonese_GentleLady', 'Japanese_CalmLady', 'Korean_SoothingLady',
  'zh_female_vv_uranus_bigtts', 'zh_female_xiaohe_uranus_bigtts', 'zh_male_m191_uranus_bigtts', 'zh_male_taocheng_uranus_bigtts',
  'multi_female_huoliyingxiao_nv_v3_uranus_bigtts', 'multi_female_cantonesefemalevoicedb_4_v3_uranus_bigtts',
  'multi_male_cantonesemalevoicedb_3_v3_uranus_bigtts', 'multi_male_jamie_v3_uranus_bigtts',
];
const sheets = [
  { file: 'voices-1.jpg', columns: 4, rows: 3 },
  { file: 'voices-2.jpg', columns: 4, rows: 3 },
  { file: 'voices-3.jpg', columns: 4, rows: 3 },
  { file: 'doubao3/voices-4.jpg', columns: 2, rows: 2 },
];
// Match the provider's public portraits by name. Assets are local so opening
// the picker never makes a network request for a particular voice.
const portraits = new Map([
  ['multi_female_tuanzi_v3_uranus_bigtts', 'tuanzi'],
  ['multi_female_zhixingnv_v3_uranus_bigtts', 'zhixingnv'],
  ['multi_female_wenrouxiaoya_v3_uranus_bigtts', 'wenrouxiaoya'],
  ['multi_male_taocheng_v3_uranus_bigtts', 'taocheng'],
  ['multi_male_m191_v3_uranus_bigtts', 'm191'],
  ['multi_male_youyoujunzi_v3_uranus_bigtts', 'youyoujunzi'],
  ['multi_male_shenyeboke_v3_uranus_bigtts', 'shenyeboke'],
  ['multi_female_sarah_v3_uranus_bigtts', 'sarah'],
]);
const images = new Map();
const assigned = new WeakMap();

function loadSheet(file) {
  if (!images.has(file)) {
    const image = new Image();
    image.src = new URL('../../assets/live/' + file, import.meta.url).href;
    images.set(file, image.decode().then(() => image, () => null));
  }
  return images.get(file);
}

/** @param {HTMLElement} element @param {string | null | undefined} voiceId */
export function showLiveAvatar(element, voiceId) {
  if (voiceId && assigned.get(element) === voiceId) return true;
  if (assigned.delete(element)) {
    element.removeAttribute('data-live-avatar');
    element.removeAttribute('data-avatar-ready');
    element.style.backgroundImage = element.style.backgroundPosition = element.style.backgroundSize = '';
  }
  const voice = allLiveVoices.find(item => item.id === voiceId);
  if (!voice) return false;
  const { name } = voice;
  let index = tiles.indexOf(voiceId);
  assigned.set(element, voiceId);
  element.setAttribute('data-live-avatar', name.startsWith('龙') ? name.slice(-1) : name[0]);
  if (typeof Image === 'undefined') return true;
  const portrait = portraits.get(voiceId);
  if (portrait) {
    void loadSheet('doubao3/' + portrait + '.png').then(image => {
      if (!image || assigned.get(element) !== voiceId) return;
      element.style.backgroundSize = 'cover';
      element.style.backgroundPosition = 'center';
      element.style.backgroundImage = `url("${image.src}")`;
      element.setAttribute('data-avatar-ready', '');
    });
    return true;
  }
  if (index < 0) return true;

  for (const { file, columns, rows } of sheets) {
    if (index >= columns * rows) {
      index -= columns * rows;
      continue;
    }
    void loadSheet(file).then(image => {
      if (!image || assigned.get(element) !== voiceId) return;
      // Crop a square inside each cell even if the source sheet isn't 4:3.
      const width = image.naturalWidth, height = image.naturalHeight;
      const size = Math.min(width / columns, height / rows) * .96;
      if (!size) return;
      const x = ((index % columns + .5) * width / columns - size / 2) / (width - size);
      const y = ((Math.floor(index / columns) + .5) * height / rows - size / 2) / (height - size);
      element.style.backgroundSize = `${100 * width / size}% ${100 * height / size}%`;
      element.style.backgroundPosition = `${100 * x}% ${100 * y}%`;
      element.style.backgroundImage = `url("${image.src}")`;
      element.setAttribute('data-avatar-ready', '');
    });
    break;
  }
  return true;
}
