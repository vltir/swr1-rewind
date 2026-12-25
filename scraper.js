import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { stdout } from 'node:process';

const BASE_URL = 'https://www.swr-vote.de/swr1bw-hitparade-2026';
const MAX_PAGES = 106;
const OUTPUT_FILE = 'public/swr1_songs.json';
const REQUEST_TIMEOUT_MS = 10_000;
const DELAY_MS = 150;

const ENTRY_PATTERN =
    /\\"title\\":\\"(?<title>(?:(?!\\",\\").)*?)\\",\\"artist\\":\\"(?<artist>.*?)\\",.*?\\"teaserURL\\":\\"(?<url>.*?)\\"/g;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchPage(url) {
    const response = await fetch(url, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
            'User-Agent': 'swr1-rewind-scraper/1.0',
            Accept: 'text/html,application/xhtml+xml',
        },
    });

    if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }

    return response.text();
}

function decodeJsonString(raw) {
    return JSON.parse(`"${raw}"`);
}

function extractSongs(html, songsByAudio) {
    ENTRY_PATTERN.lastIndex = 0;
    let count = 0;
    let match;

    while ((match = ENTRY_PATTERN.exec(html)) !== null) {
        try {
            const title = decodeJsonString(match.groups.title);
            const artist = decodeJsonString(match.groups.artist);
            const audio = decodeJsonString(match.groups.url);

            if (audio && audio.includes('.mp3')) {
                songsByAudio.set(audio, { id: 0, artist, title, audio });
                count++;
            }
        } catch {
            // Malformed escaped fields in embedded payloads are skipped.
        }
    }

    return count;
}

async function scrapeSWR() {
    const songsByAudio = new Map();
    console.log(`Starting SWR1 scrape (${MAX_PAGES} pages)...`);

    for (let page = 1; page <= MAX_PAGES; page++) {
        const url = `${BASE_URL}?p=${page}`;
        stdout.write(`[${page}/${MAX_PAGES}] `);

        try {
            const html = await fetchPage(url);
            const count = extractSongs(html, songsByAudio);
            console.log(`${count} tracks`);
        } catch (error) {
            console.log(`error: ${error.message}`);
        }

        if (page < MAX_PAGES) {
            await sleep(DELAY_MS);
        }
    }

    const songs = [...songsByAudio.values()].map((song, index) => ({
        ...song,
        id: index + 1,
    }));

    await mkdir(path.dirname(OUTPUT_FILE), { recursive: true });
    await writeFile(OUTPUT_FILE, `${JSON.stringify(songs, null, 2)}\n`, { encoding: 'utf8' });

    console.log(`Wrote ${songs.length} unique tracks to ${OUTPUT_FILE}.`);
}

scrapeSWR().catch((error) => {
    console.error('Scrape failed:', error);
    process.exitCode = 1;
});