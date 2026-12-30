import { spaceDatabaseName } from './userSpaces';

// Rebuildable data stays out of full story backups.
const database = 'SullyOS_StoryBoxVectors';
const store = 'boxes';
type Row = { theater: string; id: string; digest: string; vector: Float32Array };

async function access(write: boolean, run: (table: IDBObjectStore) => void) {
    const db = await new Promise<IDBDatabase>((resolve,reject) => {
        const req = indexedDB.open(spaceDatabaseName(database),1);
        req.onupgradeneeded = () => req.result.createObjectStore(store,{keyPath:['theater','id']});
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve(req.result);
    });
    try {
        await new Promise<void>((resolve,reject) => {
            const tx = db.transaction(store,write?'readwrite':'readonly');
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
            run(tx.objectStore(store));
        });
    } finally { db.close(); }
}

const range = (id: string) => IDBKeyRange.bound([id],[id,[]],false,true);
export async function loadBoxVectors(theater: string, live: Set<string>) {
    const rows = new Map<string,Row>();
    await access(false, table => {
        for (const id of live) {
            const request = table.get([theater,id]);
            request.onsuccess = () => { if (request.result) rows.set(id,request.result); };
        }
    });
    return rows;
}

export function deleteBoxVectors(theater: string, ids: string[]) {
    return access(true, table => ids.forEach(id => table.delete([theater,id])));
}

export function saveBoxVectors(rows: Row[]) {
    return access(true,table => rows.forEach(row => table.put(row)));
}

export async function removeBoxVectors(theater: string) {
    await access(true,table => table.delete(range(theater))).catch(()=>undefined);
}

export function clearSpaceBoxVectors(spaceId: string) {
    if (typeof indexedDB !== 'undefined') indexedDB.deleteDatabase(spaceDatabaseName(database,spaceId));
}

export async function boxDigest(value: string) {
    const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}
