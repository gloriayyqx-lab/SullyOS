// Desktop-only helper for a link-only export from an older/official web build.
// No changes to the input file, existing APK or user data. Only writes a ZIP
// after every source has supplied a recognizable original image.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import JSZip from 'jszip';

const [source, output = 'output/private-android/stickers-offline.zip', proxy = '', host = ''] = process.argv.slice(2);
if (!source) throw new Error('Usage: node scripts/make-offline-stickers.mjs <sully-stickers.json> [output.zip] [http://proxy:port] [hostname]');
const manifest = JSON.parse((await readFile(source, 'utf8')).replace(/^\uFEFF/, ''));
if (manifest.format !== 'sully-stickers' || manifest.version !== 2 || !Array.isArray(manifest.items) || !manifest.items.length || manifest.items.length > 1000) throw new Error('Expected a non-empty v2 link-only sticker manifest (max 1000 items).');
const zip = new JSZip();
const items = [];
const images = new Map();
// An explicit host filter repairs just the affected image host, leaving other stickers untouched.
const selected = manifest.items.filter(row => !host || (typeof row.url === 'string' && new URL(row.url).hostname.toLowerCase() === host.toLowerCase()));
if (!selected.length) throw new Error('No stickers match the requested hostname');
function extension(bytes) {
    if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) && bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'))) return 'png';
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 && bytes.at(-2) === 255 && bytes.at(-1) === 217) return 'jpg';
    if (['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii')) && bytes.at(-1) === 59) return 'gif';
    if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP' && bytes.length >= 12 && bytes.readUInt32LE(4) + 8 === bytes.length) return 'webp';
    throw new Error('Downloaded response is not a complete PNG/JPG/GIF/WebP image');
}
for (const [index, row] of selected.entries()) {
    if (typeof row.name !== 'string' || typeof row.group !== 'string' || typeof row.url !== 'string' || row.path) throw new Error(`Entry ${index + 1} is not a link-only record`);
    const url = new URL(row.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error(`Invalid image URL at entry ${index + 1}`);
    let image = images.get(row.url);
    if (!image) {
        const urls = [row.url];
        if (/^https:\/\/cdn\.jsdelivr\.net\/gh\/qegj567-cloud\/SullyOS-assets@main\/bgm\/SULLY\/(see|fight|w|night|an|sDN|wait|sorry)\.png$/.test(row.url)) {
            urls.unshift('https://raw.githubusercontent.com/qegj567-cloud/SullyOS-assets/main/bgm/SULLY/' + url.pathname.split('/').at(-1));
        }
        let failure;
        for (const candidate of urls) {
            try {
                const args = ['--fail','--location','--silent','--show-error','--proto','=http,https','--proto-redir','=http,https','--connect-timeout','15','--max-time','60','--max-filesize','16777216'];
                if (proxy) args.push('--proxy', proxy);
                const bytes = execFileSync(process.platform === 'win32' ? 'curl.exe' : 'curl', [...args, candidate], { maxBuffer: 16 * 1024 * 1024 });
                image = { bytes, ext: extension(bytes) };
                images.set(row.url, image);
                break;
            } catch (error) { failure = error; }
        }
        if (!image) throw new Error(`Could not download original ${index + 1}/${selected.length}; no ZIP written`, { cause: failure });
    }
    const path = `sticker-${String(index + 1).padStart(4, '0')}.${image.ext}`;
    zip.file(path, image.bytes);
    items.push({ name: row.name, group: row.group, path, sourceUrl: row.url });
    console.log(`Original ${index + 1}/${selected.length} verified (${image.ext})`);
}
zip.file('sully-stickers.json', JSON.stringify({ format: 'sully-stickers', version: 2, items }));
const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
const target = resolve(output);
await mkdir(dirname(target), { recursive: true });
await writeFile(target, bytes, { flag: 'wx' });
console.log(`Offline pack: ${target}`);
