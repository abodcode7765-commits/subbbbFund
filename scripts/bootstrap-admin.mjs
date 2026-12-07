import { initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { readFileSync } from 'fs';

// Load service account
const serviceAccount = JSON.parse(readFileSync('serviceAccountKey.json', 'utf8'));

initializeApp({
  credential: cert(serviceAccount),
  projectId: serviceAccount.project_id
});

const auth = getAuth();
const db = getFirestore();

async function bootstrapAdmin() {
  const email = 'admin@supervision-fund.local';
  const password = 'AdminPass123!';
  const name = 'مدير الصندوق';
  const username = 'admin';

  try {
    // Check if user already exists
    try {
      const existing = await auth.getUserByEmail(email);
      console.log('Admin user already exists:', existing.uid);
      return existing.uid;
    } catch (e) {
      if (e.code !== 'auth/user-not-found') throw e;
    }

    // Create Firebase Auth user
    const userRecord = await auth.createUser({
      email,
      password,
      displayName: name,
      disabled: false,
      emailVerified: true,
    });

    console.log('Created Firebase Auth user:', userRecord.uid);

    // Create Firestore document
    const userData = {
      name: name.trim(),
      username: username.trim().toLowerCase(),
      role: 'مدير الصندوق',
      group_id: null,
      group_name: '',
      permissions: [
        "dashboard", "members", "groups", "subscriptions", "payments",
        "overdue", "qittat", "marriage-aid", "expenses", "reports", "users", "settings"
      ],
      status: 'نشط',
      created_at: FieldValue.serverTimestamp(),
      firebase_uid: userRecord.uid,
    };

    await db.collection('system_users').doc(userRecord.uid).set(userData);
    console.log('Created system_users document');

    // Set Custom Claims
    await auth.setCustomUserClaims(userRecord.uid, {
      role: 'مدير الصندوق',
      group_id: null,
      permissions: userData.permissions,
      status: 'نشط',
    });
    console.log('Set Custom Claims');

    // Audit log
    await db.collection('audit_logs').add({
      action: 'bootstrap_admin',
      performedByUid: null,
      targetUserId: userRecord.uid,
      timestamp: FieldValue.serverTimestamp(),
      details: { username: username.trim().toLowerCase(), name: name.trim() },
    });
    console.log('Created audit log');

    console.log('✅ Bootstrap admin created successfully!');
    console.log('UID:', userRecord.uid);
    console.log('Email:', email);
    console.log('Password:', password);

  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  }
}

bootstrapAdmin();