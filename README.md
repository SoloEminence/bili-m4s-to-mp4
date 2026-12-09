# bili-m4s-to-mp4

Merge Bilibili cache files (`video.m4s` + `audio.m4s`) into **one MP4 with sound**. No ffmpeg, no re-encoding, nothing uploaded. Works from the command line (Node 20+) and in the browser.

[中文说明](#中文说明) · **No install? Use the online version:** [Bilibili M4S to MP4 converter](https://bilivideodownloader.com/bilibili-m4s-to-mp4) (runs in your browser)

## Why your .m4s files won't play

When you download a video in the Bilibili app or the PC client, it saves two files instead of one video:

- one `.m4s` file holds only the picture, the other only the sound (Bilibili streams them separately, as DASH);
- the **PC client** also puts 9 bytes of padding (`000000000`) at the start of each file, so players refuse to open them.

This tool strips the padding, works out which file is video and which is audio, and joins them into one MP4. It copies the streams as they are, so there is no quality loss and big files merge about as fast as your disk can copy them.

## Command line

```bash
# two files, in any order
npx github:SoloEminence/bili-m4s-to-mp4 30080.m4s 30280.m4s -o video.mp4

# or point it at the folder that holds them
npx github:SoloEminence/bili-m4s-to-mp4 "D:/Bilibili/1234567890" -o video.mp4

# one file: just strip the PC-client padding
npx github:SoloEminence/bili-m4s-to-mp4 30280.m4s          # → 30280.m4a
```

Without `-o` the result is saved as `merged.mp4` next to the input. Existing files are never overwritten.

### Where Bilibili keeps the cache

| Client | Folder | Files |
|---|---|---|
| Android app | `Android/data/tv.danmaku.bili/download/<video>/c_<part>/<quality>/` | `video.m4s`, `audio.m4s` |
| Windows / Mac desktop client | the download folder set in its settings, one folder per video | two `.m4s` files with long numeric names |

Folder names change between app versions. Old versions saved `.blv` (FLV) files instead. Those are a different format, and this tool tells you so instead of producing a broken file.

## As a library (Node or browser)

```js
// npm install github:SoloEminence/bili-m4s-to-mp4
import { convertM4s } from 'bili-m4s-to-mp4';

const { blob, kind, paddingRemoved } = await convertM4s([videoFile, audioFile]); // File or Blob
// kind: 'merged' | 'video' | 'audio'
```

Only the small header boxes are read into memory. The media data is passed through as `Blob` slices, so large files don't need large amounts of RAM.

## Limits

- Expects the usual Bilibili layout: fragmented MP4 with one track per file. Anything else throws `MergeUnsupported`. If you hit that, `ffmpeg -i video.m4s -i audio.m4s -c copy out.mp4` is the fallback.
- It doesn't download anything. To save a video from a link instead, use [BiliVideoDownloader](https://bilivideodownloader.com).

## Tests

```bash
npm test
```

The fixtures are 4-second synthetic clips made with ffmpeg's built-in test sources, not Bilibili content.

---

## 中文说明

把哔哩哔哩缓存文件（`video.m4s` + `audio.m4s`）合并成**一个有声音的 MP4**。不需要 ffmpeg，不重新编码，文件不上传。

- 手机 App 和电脑客户端缓存的视频，画面和声音分成两个 `.m4s` 文件；
- **电脑客户端**还会在每个文件开头加 9 个字节的 `000000000`，所以播放器打不开。

本工具会去掉这些填充字节，自动识别哪个是视频、哪个是音频，然后直接合并（流复制，无损，速度接近磁盘复制）。

```bash
npx github:SoloEminence/bili-m4s-to-mp4 30080.m4s 30280.m4s -o 视频.mp4
npx github:SoloEminence/bili-m4s-to-mp4 "D:/Bilibili/1234567890"     # 指定缓存文件夹
```

不想装 Node？可以用在线版：[B站 M4S 转 MP4](https://bilivideodownloader.com/zh/bilibili-m4s-to-mp4)（在浏览器里本地处理）。

旧版本的 `.blv`（FLV）缓存不是同一种格式，本工具会提示而不会输出损坏的文件。

## License

MIT
