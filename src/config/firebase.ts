import { initializeApp, getApps, FirebaseApp } from 'firebase/app';
import { getAuth, Auth, setPersistence, inMemoryPersistence, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, Firestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getFunctions, Functions, connectFunctionsEmulator } from 'firebase/functions';

// Only use emulators when explicitly enabled via env var (for local development with emulators)
const useEmulators = import.meta.env.VITE_USE_FIREBASE_EMULATOR === 'true';

const projectId = useEmulators ? 'supervision-fund' : import.meta.env.VITE_FIREBASE_PROJECT_ID;

export const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: useEmulators ? 'localhost:9199' : import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

let app: FirebaseApp;
if (getApps().length === 0) {
  app = initializeApp(firebaseConfig);
} else {
  app = getApps()[0];
}

export const auth: Auth = getAuth(app);
setPersistence(auth, inMemoryPersistence);

export const db: Firestore = getFirestore(app);

export const functions: Functions = getFunctions(app, 'us-central1');

if (useEmulators) {
  console.log('[FirebaseConfig] Connecting to emulators...');
  connectFirestoreEmulator(db, '127.0.0.1', 8081);
  connectAuthEmulator(auth, 'http://127.0.0.1:9199', { disableWarnings: true });
  connectFunctionsEmulator(functions, '127.0.0.1', 5002);
  console.log('[FirebaseConfig] Connected to emulators');
} else {
  console.log('[FirebaseConfig] Production mode - using live Firebase services');
}

export { app };
export default app;