import type { StoryTheaterEntry } from '../types';
import { openDB } from './db';
import { autoShareRecipient } from './storyMemoryDates';
import { DEFAULT_STORY_ARCHIVE_MAX_TOKENS, resolveStoryArchiveMaxTokens } from './storyTheater';

/** Count settings in this space without retaining story text, drafts or identities. */
export async function readStoryTheaterUsage() {
    const db = await openDB();
    const counts = { lines: 0, branches: 0, reviewEnabled: 0, autoShareEnabled: 0, sceneHeaderEnabled: 0, summaryMemoryApi: 0, customSummaryBudget: 0 };
    if (!db.objectStoreNames.contains('story_theaters')) return counts;
    return new Promise<typeof counts>((resolve, reject) => {
        const tx = db.transaction('story_theaters', 'readonly');
        tx.oncomplete = () => resolve(counts);
        tx.onabort = () => reject(tx.error || new Error('读取剧情设置失败'));
        tx.onerror = () => reject(tx.error);
        const request = tx.objectStore('story_theaters').openCursor();
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return;
            const entry = cursor.value as StoryTheaterEntry;
            if (!entry.writesToCharacterMemory) {
                counts.lines++;
                if (entry.branch?.parentId) counts.branches++;
                if (entry.archiveReviewEnabled === true) counts.reviewEnabled++;
                if (autoShareRecipient(entry)) counts.autoShareEnabled++;
                if (entry.showStorySceneHeader === true) counts.sceneHeaderEnabled++;
                if (entry.archiveUseMemoryApi === true) counts.summaryMemoryApi++;
                if (resolveStoryArchiveMaxTokens(entry.archiveMaxTokens) !== DEFAULT_STORY_ARCHIVE_MAX_TOKENS) counts.customSummaryBudget++;
            }
            cursor.continue();
        };
    });
}
