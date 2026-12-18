import mongoose from 'mongoose';
import { ensureMarketplaceIndexes } from '../models/index.js';

const StoreSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
  },
  { timestamps: true }
);

const StoreDoc = mongoose.models.StoreDoc || mongoose.model('StoreDoc', StoreSchema);

const COLLECTION_KEYS = [
  ['users', 'users'],
  ['products', 'products'],
  ['categories', 'categories'],
  ['bookings', 'bookings'],
  ['returns', 'returns'],
  ['vendors', 'vendors'],
  ['coupons', 'coupons'],
  ['banners', 'banners'],
  ['settlements', 'settlements'],
  ['transactions', 'transactions'],
  ['paymentOrders', 'paymentorders'],
  ['tickets', 'tickets'],
  ['damageReports', 'damagereports'],
  ['partnerListings', 'partnerlistings'],
  ['reviews', 'reviews'],
  ['auditLogs', 'auditlogs'],
  ['inventoryReservations', 'inventoryreservations'],
  ['rentals', 'rentals'],
  ['returnInspections', 'returninspections'],
  ['deliveryAssignments', 'deliveryassignments'],
  ['refunds', 'refunds'],
  ['notifications', 'notifications'],
  ['disputes', 'disputes'],
  ['occasions', 'occasions'],
  ['categoryRequests', 'categoryrequests'],
];

const CONFIG_KEYS = ['settings', 'permissions', 'profiles', 'emails', 'otps', 'rentalPolicy'];

let mongoReady = false;
let syncQueue = Promise.resolve();

export async function writeAllCollections(dbRef) {
  const nativeDb = mongoose.connection.db;
  if (!nativeDb) return;

  // 1. Sync main StoreDoc backup
  await StoreDoc.findOneAndUpdate(
    { key: 'stylezora_main' },
    { key: 'stylezora_main', payload: dbRef },
    { upsert: true }
  );

  // 2. Sync each array entity to its own MongoDB collection
  for (const [dbKey, colName] of COLLECTION_KEYS) {
    const arr = Array.isArray(dbRef[dbKey]) ? dbRef[dbKey] : [];
    const col = nativeDb.collection(colName);
    await col.deleteMany({});
    if (arr.length > 0) {
      const docs = arr.map((item) => {
        const copy = { ...item };
        delete copy._id;
        return copy;
      });
      await col.insertMany(docs);
    }
  }

  // 3. Sync config/map objects into appconfigs collection
  const cfgCol = nativeDb.collection('appconfigs');
  for (const cfgKey of CONFIG_KEYS) {
    await cfgCol.updateOne(
      { key: cfgKey },
      { $set: { key: cfgKey, value: dbRef[cfgKey] ?? {}, updatedAt: new Date() } },
      { upsert: true }
    );
  }
}

export async function connectMongoStore(dbRef) {
  const uri = (process.env.MONGODB_URI || '').trim();
  if (!uri) {
    console.log('MONGODB_URI not set — using local JSON store (backend/data.json)');
    return false;
  }

  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 3500 });
    mongoReady = true;

    const nativeDb = mongoose.connection.db;
    const prodCount = await nativeDb.collection('products').countDocuments();
    const doc = await StoreDoc.findOne({ key: 'stylezora_main' }).lean();

    if (prodCount > 0) {
      // Hydrate dbRef from individual MongoDB collections
      for (const [dbKey, colName] of COLLECTION_KEYS) {
        const docs = await nativeDb.collection(colName).find({}, { projection: { _id: 0 } }).toArray();
        if (Array.isArray(docs) && docs.length > 0) dbRef[dbKey] = docs;
      }
      const cfgDocs = await nativeDb.collection('appconfigs').find({}, { projection: { _id: 0 } }).toArray();
      cfgDocs.forEach((c) => {
        if (c?.key && c.value !== undefined) dbRef[c.key] = c.value;
      });
      console.log('MongoDB connected & hydrated all StyleZora collections');
    } else if (doc?.payload && typeof doc.payload === 'object') {
      Object.assign(dbRef, doc.payload);
      await writeAllCollections(dbRef);
      console.log('MongoDB connected & migrated StoreDoc into all collections');
    } else {
      await writeAllCollections(dbRef);
      console.log('MongoDB connected & seeded all StyleZora collections');
    }

    await ensureMarketplaceIndexes();
    return true;
  } catch (err) {
    mongoReady = false;
    console.warn(`MongoDB unavailable (${err.message}) — continuing with backend/data.json`);
    return false;
  }
}

export function syncMongoStore(dbRef) {
  if (!mongoReady) return;
  const snapshot = JSON.parse(JSON.stringify(dbRef));
  syncQueue = syncQueue
    .then(() => writeAllCollections(snapshot))
    .catch((err) => {
      console.warn('MongoDB sync warning:', err.message);
    });
}
