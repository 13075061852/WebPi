# 实时语音角色头像

星环的 48 个角色各有独立头像，包含 40 幅内置 ImageGen 生成的原创头像和 8 幅来自火山引擎的同名头像。形象仅用于区分声音，不代表配音者的真实外貌或国籍。

## 前三张头像图集

本次未从 [CosyVoice](https://help.aliyun.com/zh/model-studio/cosyvoice-voice-list)、[Qwen-Audio](https://help.aliyun.com/zh/model-studio/qwen-audio-tts-voice-list)、[MiniMax](https://platform.minimax.cn/docs/guides/speech-voice-management) 和 [豆包](https://docs.volcengine.com/docs/doubao-voice/tone-list-3?lang=zh) 的公开音色目录中取得可直接配对使用的头像。火山引擎另有需要额外鉴权的 [ListSpeakers 接口](https://docs.volcengine.com/docs/doubao-voice/list-speakers-large-model-sound-list-new-interface?lang=zh)。应用只加载本地图片。

每张图按四列三行保存为 JPEG。通话栏、音色与语言选择窗口、语音设置共用 [音色 ID 和头像位置表](../src/renderer/js/live/live-avatar.mjs)。角色顺序从左到右、从上到下，以位置表为准。图一第 8 格分配给 Kyong，图二第 10 格分配给龙天。

## 生成提示词

每次生成使用下列公共段落，接上对应图片的角色段落。角色名仅供创作参考。

```text
Create one perfectly regular 4-column by 3-row RECTANGULAR sprite atlas, EXACTLY TWELVE distinct adult voice assistant profile portraits. Landscape 4:3 image. The 4 x 3 grid fills the entire canvas edge to edge, with exactly twelve same-sized SQUARE panels, each panel is a different flat, solid-colored muted pastel background. Edges touch each other. No gutters, no lines, no margins, no borders, no circles, no labels or text. Every portrait is centered precisely at center of its own tile for later circular CSS cropping, head and shoulders, face fills 58% width of the cell; top hair and chin clear of edges, eyes at 47% height, shoulders cropped along bottom edge. Premium editorial illustration for a professional desktop app, elegant contemporary East Asian character design, adult proportional faces, crisp shapes with carefully drawn facial features and twinkling natural eyes, stylish hair with discrete graphic highlights, restrained color palette, confident clean warm linework, subtle flat cel shadows. High readability at 38px, charismatic, approachable distinct personalities. No photorealism, no gradients, no decorative elements or extra figures. Exactly one face per square. Exact roster from left to right, top to bottom:
```

### [第 1 张](../src/renderer/assets/live/voices-1.jpg)

```text
Top row FOUR CHINESE WOMEN: 1 bright professional dark shoulder-length straight hair ivory high collar on sage; 2 cheerful energetic copper messy bun and light yellow blouse on apricot; 3 calm precise woman short angular black bob with round silver glasses on cool periwinkle; 4 elegant long wavy dark hair pearl earrings and burgundy blazer on dusty rose.
Second row FOUR CHINESE WOMEN: 5 soft gentle woman long chestnut hair light pink knit on peach; 6 warm woman in her 30s with loose low bun, teal boatneck on mint; 7 playful adult woman with short pixie cut wearing orange sweatshirt, bright smile on sky blue; 8 confident woman auburn high ponytail side swept bangs and white shirt on lilac.
Bottom row FOUR CHINESE MEN: 9 thoughtful scholar with softly parted black hair thin glasses in navy on light blue; 10 distinguished middle-aged man short salt pepper hair, short mustache and beard in dark jacket on tan; 11 athletic happy young adult cropped brown hair white headphones on butter yellow; 12 warm sunny youthful adult man soft black wavy curls green casual sweater on aqua.
```

### [第 2 张](../src/renderer/assets/live/voices-2.jpg)

```text
Top row: 1 Abby, smart young adult African American woman with very curly soft brown hair, caramel sweater and kind smile on pale lilac; 2 David, affable American adult man with short dark blond hair, stubble and blue oxford shirt on pastel mint; 3 Emily, British adult woman with wavy strawberry-blonde bob, green eyes and soft freckles wearing a navy top on light peach; 4 Eric, British adult man with wavy brown hair, smart black glasses and charcoal knit on pale sage.
Middle row: 5 Chinese Cantonese thoughtful polished woman with glossy dark side-parted shoulder-length curls, green drop earrings and teal jacket on warm cream; 6 Chinese Cantonese elegant young adult woman with delicate chignon, strands at side and a mauve top on powder pink; 7 young adult Cantonese man with lively smile, brown fringe, tangerine collar on sea blue; 8 Tomoka, mature Japanese woman with neat chin length black hair, soft side bangs and dark red silk scarf on faded ochre.
Bottom row: 9 Riko, Japanese cheerful adult woman, short copper brown hair and messy bangs, lemon hoodie on lavender; 10 Kyong, self-assured Chinese adult man with a rational, resonant voice with parted black hair in soft gray blazer lavender t-shirt on pastel blue; 11 charismatic Chinese adult female storyteller with softly swept dark brown hair styled into a half-up knot and cobalt shirt on pink; 12 Chinese adult woman with shoulder-length slightly wavy black hair, wispy bangs, confident warm smile and white sweater on aqua.
```

### [第 3 张](../src/renderer/assets/live/voices-3.jpg)

```text
Top row: 1 bright contemporary Chinese adult female presenter, high hair bun with golden clip, red jacket on peach; 2 Chinese man in his thirties, slightly messy short black hair, thin silver rectangular glasses, khaki coat on sage; 3 warm Chinese female best friend, mid-length chestnut hair, smile with dimples, apricot sweatshirt on powder blue; 4 gentle Chinese gentleman with neat side parted black hair, angular face, wine turtleneck on pale gold.
Middle row: 5 calm adult American man, strong jaw short brown hair with neatly trimmed beard, pale blue shirt on ochre; 6 stylish Cantonese adult woman with black hair in an elegant updo, jade earrings and cream top on lilac; 7 Japanese adult woman, calm straight black bob with full fringe, grey casual blazer on cool pale green; 8 Korean adult woman with long wavy brown hair and soft natural makeup, blush shirt on light rose.
Bottom row: 9 lively Chinese young adult woman with high short ponytail, white headphones and aquamarine sweater on yellow; 10 smart young Chinese adult woman with short black hair and round dark glasses, soft lemon cardigan on mint; 11 confident Chinese man with short side swept hair and sharp brow, dark blue sports jacket and white T-shirt on periwinkle; 12 sunny Chinese young adult man with curly dark brown top and a friendly open smile, casual ivory hoodie on coral.
```

## 豆包语音 3.0

星环收录了 [3.0 音色目录](https://docs.volcengine.com/docs/doubao-voice/voice-list-3-0-1?lang=zh)中的 12 位角色。8 张 PNG 来自火山引擎 [ListSpeakers 文档](https://docs.volcengine.com/docs/doubao-voice/list-speakers-large-model-sound-list-new-interface?lang=zh)列举的公开头像目录。下表按同名角色匹配，公开目录没有注明这些头像与 3.0 专属 ID 的绑定关系。图片权益归原权利人所有。

| 角色 | 本地头像 |
| --- | --- |
| [团子](https://lf3-static.bytednsdoc.com/obj/eden-cn/lm_hz_ihsph/ljhwZthlaukjlkulzlp/portal/bigtts/avatar/%E5%9B%A2%E5%AD%90.png) | [tuanzi.png](../src/renderer/assets/live/doubao3/tuanzi.png) |
| [知性女声](https://lf3-static.bytednsdoc.com/obj/eden-cn/lm_hz_ihsph/ljhwZthlaukjlkulzlp/portal/bigtts/avatar/%E7%9F%A5%E6%80%A7%E5%A5%B3%E5%A3%B0.png) | [zhixingnv.png](../src/renderer/assets/live/doubao3/zhixingnv.png) |
| [温柔小雅](https://lf3-static.bytednsdoc.com/obj/eden-cn/lm_hz_ihsph/ljhwZthlaukjlkulzlp/portal/bigtts/avatar/%E6%B8%A9%E6%9F%94%E5%B0%8F%E9%9B%85.png) | [wenrouxiaoya.png](../src/renderer/assets/live/doubao3/wenrouxiaoya.png) |
| [小天](https://lf3-static.bytednsdoc.com/obj/eden-cn/lm_hz_ihsph/ljhwZthlaukjlkulzlp/portal/bigtts/avatar/%E5%B0%8F%E5%A4%A9.png) | [taocheng.png](../src/renderer/assets/live/doubao3/taocheng.png) |
| [云舟](https://lf3-static.bytednsdoc.com/obj/eden-cn/lm_hz_ihsph/ljhwZthlaukjlkulzlp/portal/bigtts/avatar/%E4%BA%91%E8%88%9F.png) | [m191.png](../src/renderer/assets/live/doubao3/m191.png) |
| [悠悠君子](https://lf3-static.bytednsdoc.com/obj/eden-cn/lm_hz_ihsph/ljhwZthlaukjlkulzlp/portal/bigtts/avatar/%E6%82%A0%E6%82%A0%E5%90%9B%E5%AD%90.png) | [youyoujunzi.png](../src/renderer/assets/live/doubao3/youyoujunzi.png) |
| [深夜播客](https://lf3-static.bytednsdoc.com/obj/eden-cn/lm_hz_ihsph/ljhwZthlaukjlkulzlp/portal/bigtts/avatar/%E6%B7%B1%E5%A4%9C%E6%92%AD%E5%AE%A2.png) | [shenyeboke.png](../src/renderer/assets/live/doubao3/shenyeboke.png) |
| [Sarah](https://lf3-static.bytednsdoc.com/obj/eden-cn/lm_hz_ihsph/ljhwZthlaukjlkulzlp/portal/bigtts/avatar/Sarah.png) | [sarah.png](../src/renderer/assets/live/doubao3/sarah.png) |

### [第 4 张](../src/renderer/assets/live/doubao3/voices-4.jpg)

另外四位角色使用内置 ImageGen 生成的原创头像，按两列两行排列。第一行是活力小满、粤语小洁，第二行是粤语小滨、Jamie。

```text
Create ONE square sprite atlas for a polished desktop voice assistant. It is a 2-column by 2-row grid of four different fictional adult studio voice profiles. Four EQUAL square tiles, each 50% by 50% of the canvas, exactly touching with no frame, no grid lines, no borders, no padding, no gutter, no text, no letters, no labels, no icons, no circles. One very clearly centered photorealistic headshot per square for later circular CSS masking. Soft clean portrait photography, beautiful natural light, subtle highlights on hair and eyes, simple single flat solid colored backgrounds with no gradients or scenery. Close-up faces from top hair to bottom of neck, with just the collar visible. Face fills roughly 63% of each tile width, centered, eyes at 46% tile height. Cohesive and refined, friendly, warm, clear at 36px. Top left: Xiaoman, energetic cheerful Chinese woman in her mid-twenties with a high dark wavy ponytail, lively warm smile, coral crewneck, solid pale apricot background. Top right: Xiaojie, thoughtful and elegant Cantonese woman from Hong Kong in her early thirties with a shoulder length dark brown bob, soft side part, tiny pearl stud earrings, mint green blouse, restrained smile, solid powder lavender background. Bottom left: Xiaobin, relaxed approachable Hong Kong Chinese man in his late twenties with tidy side-parted swept black hair, relaxed smile and a sage casual shirt, solid pale sky-blue background. Bottom right: Jamie, kind American man in his early thirties with short wavy dark blond hair, neat stubble, blue-gray eyes, white collared shirt, solid pale turquoise background. Exactly two women on top, two men below, all looking at camera.
```
