import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import {
  initializeApp,
  getApps,
  FirebaseApp,
} from 'firebase/app';
import {
  getAuth,
  signOut,
  onAuthStateChanged,
  User,
  Auth,
  updatePassword,
  signInWithEmailAndPassword,
  setPersistence,
  inMemoryPersistence,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  serverTimestamp,
  runTransaction,
  Firestore,
  collection,
  query,
  where,
  getDocs,
  limit,
  updateDoc,
} from 'firebase/firestore';
import { firebaseConfig } from '../config/firebase';
import { PageId, SessionUser } from '../types';
import { hashPassword } from '../services/firestore';
import { firestoreService } from '../services/firestore';

const USERNAME_DOMAIN = 'supervision-fund.local';

interface AuthContextType {
  user: SessionUser | null;
  loading: boolean;
  authInitialized: boolean;
  isLoggingIn: boolean;
  globalLoading: boolean;
  setGlobalLoading: (loading: boolean) => void;
  login: (username: string, password: string) => Promise<{ ok: boolean; error?: string; mustChangePassword?: boolean }>;
  logout: () => Promise<void>;
  changePasswordForced: (newPassword: string) => Promise<{ success: boolean; message: string }>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<{ success: boolean; message: string }>;
  hasPermission: (page: PageId) => boolean;
  refreshUser: () => Promise<void>;
}

let app: FirebaseApp;
let auth: Auth;
let db: Firestore;

function initializeFirebase() {
  if (getApps().length === 0) {
    app = initializeApp(firebaseConfig);
  } else {
    app = getApps()[0];
  }
  auth = getAuth(app);
  db = getFirestore(app);
  setPersistence(auth, inMemoryPersistence);
}

initializeFirebase();

async function loadUserDataFromFirestore(userId: string): Promise<SessionUser | null> {
  try {
    // If userId looks like an email, extract username and query by username
    let userDoc;
    if (userId.includes('@')) {
      const username = userId.split('@')[0];
      const userData = await firestoreService.getUserByUsername(username);
      if (!userData) return null;
      userDoc = await getDoc(doc(db, 'system_users', userData.id));
    } else {
      userDoc = await getDoc(doc(db, 'system_users', userId));
    }
    
    if (!userDoc?.exists()) return null;

    const userData = userDoc.data();
    if (userData.status === 'معطل') return null;

    // Check if sessions have been revoked (admin reset/set password)
    // If sessions_revoked_at exists, force logout by returning null
    if (userData.sessions_revoked_at != null) {
      console.log('[AuthContext] Sessions revoked for user, forcing logout:', userId);
      return null;
    }

    let groupId = userData.group_id || null;
    let groupName = userData.group_name || '';

    // Self-healing: If user is a group leader but groupId is missing or invalid,
    // find the correct group by matching leader_user_id with user's UID
    if (userData.role === 'رئيس المجموعة' && (!groupId || groupId === '')) {
      try {
        const groupsRef = collection(db, 'groups');
        const q = query(groupsRef, where('leader_user_id', '==', userDoc.id), limit(1));
        const snap = await getDocs(q);
        if (!snap.empty) {
          const groupData = snap.docs[0].data();
          groupId = snap.docs[0].id;
          groupName = groupData.name || '';
          console.log('[AuthContext] Self-healing: Found group for leader:', groupId, groupName);
          
          // Update the user document with correct group_id
          await updateDoc(doc(db, 'system_users', userDoc.id), {
            group_id: groupId,
            group_name: groupName,
            updated_at: serverTimestamp(),
          });
        } else {
          console.warn('[AuthContext] Self-healing: No group found for leader:', userDoc.id);
        }
      } catch (healError) {
        console.error('[AuthContext] Self-healing failed:', healError);
      }
    }

    const createdAt = userData.created_at?.toDate?.()?.toISOString().split('T')[0] ?? '';

    return {
      id: userDoc.id,
      uid: userDoc.id,
      name: userData.name,
      username: userData.username,
      role: userData.role,
      groupId,
      groupName,
      permissions: (userData.permissions ?? []) as PageId[],
      status: userData.status,
      createdAt,
      mustChangePassword: userData.must_change_password === true,
    };
  } catch (error) {
    console.error('Error loading user data:', error);
    return null;
  }
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [authInitialized, setAuthInitialized] = useState(false);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [globalLoading, setGlobalLoading] = useState(false);

  const loadUserDataFromFirebase = useCallback(async (firebaseUser: User | null) => {
    if (firebaseUser) {
      // Use Firebase UID directly (matches Firestore document ID after migration)
      // loadUserDataFromFirestore handles both UID and email formats
      const userData = await loadUserDataFromFirestore(firebaseUser.uid);
      setUser(userData);
    } else {
      setUser(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    let mounted = true;
    let authListenerFired = false;

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!mounted) return;
      authListenerFired = true;

      await loadUserDataFromFirebase(firebaseUser);
      setAuthInitialized(true);
    });

    const fallbackTimer = setTimeout(() => {
      if (mounted && !authListenerFired) {
        console.log('[AuthContext] onAuthStateChanged fallback triggered');
        setUser(null);
        setLoading(false);
        setAuthInitialized(true);
      }
    }, 5000);

    return () => {
      mounted = false;
      clearTimeout(fallbackTimer);
    };
  }, []);

  const login = async (username: string, password: string): Promise<{ ok: boolean; error?: string; mustChangePassword?: boolean }> => {
    try {
      setIsLoggingIn(true);
      setGlobalLoading(true);

      // Find user by username in Firestore (system_users collection)
      const userData = await firestoreService.getUserByUsername(username);
      
      if (!userData) {
        setIsLoggingIn(false);
        setGlobalLoading(false);
        return { ok: false, error: 'بيانات الدخول غير صحيحة' };
      }

      if (userData.status === 'معطل') {
        setIsLoggingIn(false);
        setGlobalLoading(false);
        return { ok: false, error: 'هذا الحساب معطل حالياً. يرجى التواصل مع مدير الصندوق.' };
      }

      // Verify password against stored hash in Firestore
      const passwordHash = await hashPassword(password);
      const userDoc = await getDoc(doc(db, 'system_users', userData.id));
      if (!userDoc.exists()) {
        setIsLoggingIn(false);
        setGlobalLoading(false);
        return { ok: false, error: 'بيانات المستخدم غير موجودة' };
      }
      
      const userDocData = userDoc.data();
      const storedHash = userDocData.password_hash;
      if (!storedHash || storedHash !== passwordHash) {
        setIsLoggingIn(false);
        setGlobalLoading(false);
        return { ok: false, error: 'بيانات الدخول غير صحيحة' };
      }

      // Sign in with Firebase Auth to populate request.auth in Firestore rules
      const baseEmail = `${username.toLowerCase()}@supervision-fund.local`;
      let firebaseUid: string | null = null;
      let migrationEmail: string | null = null;
      try {
        const cred = await signInWithEmailAndPassword(auth, baseEmail, password);
        firebaseUid = cred.user.uid;
      } catch (authError: any) {
        // If user doesn't exist in Firebase Auth, try stored migration email first
        if (authError.code === 'auth/user-not-found') {
          const storedMigrationEmail = userDocData.firebase_auth_email;
          if (storedMigrationEmail) {
            try {
              console.log('[AuthContext] Trying stored migration email for user-not-found:', storedMigrationEmail);
              const cred = await signInWithEmailAndPassword(auth, storedMigrationEmail, password);
              firebaseUid = cred.user.uid;
              migrationEmail = storedMigrationEmail;
            } catch (storedEmailError) {
              console.warn('[AuthContext] Stored migration email failed:', storedEmailError);
            }
          }
          
          if (!firebaseUid) {
            try {
              const { createUserWithEmailAndPassword, signInWithEmailAndPassword } = await import('firebase/auth');
              // Use migration email pattern (not baseEmail) to avoid creating duplicate users
              migrationEmail = `${username.toLowerCase()}+migrated@supervision-fund.local`;
              try {
                const cred = await createUserWithEmailAndPassword(auth, migrationEmail, password);
                firebaseUid = cred.user.uid;
              } catch (createError: any) {
                // If email already exists, try signing in with it
                if (createError.code === 'auth/email-already-in-use') {
                  console.log('[AuthContext] Migration email already exists, trying to sign in:', migrationEmail);
                  const cred = await signInWithEmailAndPassword(auth, migrationEmail, password);
                  firebaseUid = cred.user.uid;
                } else {
                  throw createError;
                }
              }
            } catch (createError) {
              console.warn('Firebase Auth user creation failed:', createError);
            }
          }
        } 
        // If user exists but wrong password (old UUID password from old createUser logic)
        // Check if user document has a stored migration email first
        else if (authError.code === 'auth/wrong-password' || authError.code === 'auth/invalid-credential') {
          // Try stored migration email from user document
          const storedMigrationEmail = userDocData.firebase_auth_email;
          if (storedMigrationEmail) {
            try {
              console.log('[AuthContext] Trying stored migration email:', storedMigrationEmail);
              const cred = await signInWithEmailAndPassword(auth, storedMigrationEmail, password);
              firebaseUid = cred.user.uid;
              migrationEmail = storedMigrationEmail;
              console.log('[AuthContext] Stored migration email sign-in successful, firebaseUid:', firebaseUid);
            } catch (storedEmailError: any) {
              console.warn('[AuthContext] Stored migration email failed:', storedEmailError?.code, storedEmailError?.message);
              // If migration email exists but has wrong password (password was changed in settings),
              // we need to create a NEW migration email to avoid collision
              if (storedEmailError.code === 'auth/invalid-credential' || storedEmailError.code === 'auth/wrong-password') {
                console.log('[AuthContext] Migration email has stale password, will create new migration email');
              }
              // Fall through to create new
            }
          }
          
          if (!firebaseUid) {
            console.warn('Firebase Auth password mismatch - creating new auth user with real password');
            try {
              const { createUserWithEmailAndPassword, signInWithEmailAndPassword } = await import('firebase/auth');
              // Use modified email to avoid collision: username+migrated@domain (add timestamp if needed)
              migrationEmail = `${username.toLowerCase()}+migrated@supervision-fund.local`;
              try {
                console.log('[AuthContext] Creating new Firebase Auth user with migration email:', migrationEmail);
                const cred = await createUserWithEmailAndPassword(auth, migrationEmail, password);
                firebaseUid = cred.user.uid;
                console.log('[AuthContext] Created new Firebase Auth user for migration:', firebaseUid);
              } catch (createError: any) {
                // If email already exists (stale migration email), generate unique one with timestamp
                if (createError.code === 'auth/email-already-in-use') {
                  console.log('[AuthContext] Migration email already exists, generating unique one');
                  migrationEmail = `${username.toLowerCase()}+migrated${Date.now()}@supervision-fund.local`;
                  const cred = await createUserWithEmailAndPassword(auth, migrationEmail, password);
                  firebaseUid = cred.user.uid;
                  console.log('[AuthContext] Created new Firebase Auth user with unique migration email:', firebaseUid);
                } else {
                  throw createError;
                }
              }
            } catch (createError) {
              console.error('Failed to create migrated auth user:', createError);
              throw new Error('فشل إنشاء حساب مصادقة جديد للمزامنة. تواصل مع الدعم الفني.');
            }
          }
        } else {
          throw authError;
        }
      }

      // MIGRATION: If Firestore user ID != Firebase Auth UID, migrate the document
      // Use simple writes (no transaction) to avoid quota issues from reads
      // MUST complete before returning so Firestore rules can find the user document
      if (firebaseUid && userData.id !== firebaseUid) {
        try {
          console.log('[AuthContext] Starting migration from:', userData.id, 'to:', firebaseUid);
          
          // Check if Firebase UID document already exists
          const newDocRef = doc(db, 'system_users', firebaseUid);
          const newDocSnap = await getDoc(newDocRef);
          if (!newDocSnap.exists()) {
            // Write new document with Firebase UID (no read needed - we already have userDocData)
            await setDoc(newDocRef, {
              ...userDocData,
              password_hash: userDocData.password_hash,
              updated_at: serverTimestamp(),
              // Store migration email for future logins
              firebase_auth_email: migrationEmail,
              // Ensure all required fields for self-migration rule
              role: userDocData.role || 'رئيس المجموعة',
              status: userDocData.status || 'نشط',
              group_id: userDocData.groupId || userDocData.group_id || '',
              permissions: userDocData.permissions || [],
              username: userDocData.username,
              name: userDocData.name,
            });
            
            // Delete old document
            const oldDocRef = doc(db, 'system_users', userData.id);
            await deleteDoc(oldDocRef);
            
            console.log('[AuthContext] Migration completed successfully');
            
            // CRITICAL: Update group's leader_user_id to new Firebase UID
            // This ensures self-healing and future logins work correctly
            try {
              const groupsRef = collection(db, 'groups');
              const groupQuery = query(groupsRef, where('leader_user_id', '==', userData.id), limit(1));
              const groupSnap = await getDocs(groupQuery);
              if (!groupSnap.empty) {
                const groupRef = doc(db, 'groups', groupSnap.docs[0].id);
                await updateDoc(groupRef, {
                  leader_user_id: firebaseUid,
                  updated_at: serverTimestamp(),
                });
                console.log('[AuthContext] Updated group leader_user_id to new Firebase UID:', firebaseUid);
              }
            } catch (groupUpdateError) {
              console.error('[AuthContext] Failed to update group leader_user_id:', groupUpdateError);
            }
            
            // CRITICAL: Re-authenticate with new UID to update Firebase Auth session
            // This ensures onAuthStateChanged uses the new UID going forward
            try {
              console.log('[AuthContext] Re-authenticating with new UID...');
              await signOut(auth);
              if (migrationEmail) {
                await signInWithEmailAndPassword(auth, migrationEmail, password);
              }
              console.log('[AuthContext] Re-authentication successful, Firebase Auth session updated');
            } catch (reauthError) {
              console.error('[AuthContext] Re-authentication failed:', reauthError);
              // If re-auth fails, continue with current session but log warning
            }
            
          } else {
            console.log('[AuthContext] Firebase UID document already exists, skipping migration');
          }
        } catch (migrationError: any) {
          const isQuotaError = migrationError?.code === 'resource-exhausted' || 
                               migrationError?.message?.includes('quota') ||
                               migrationError?.message?.includes('429') ||
                               migrationError?.message?.includes('Too Many Requests');
          
          console.error('[AuthContext] Migration failed:', migrationError);
          
          // If quota exceeded, log but don't fail login - user can use old ID for this session
          if (isQuotaError) {
            console.log('[AuthContext] Quota exceeded during migration, using old ID for this session');
            // Use old ID for this session since migration failed
            firebaseUid = userData.id;
          } else {
            // For other errors, still don't fail login but log error
            console.log('[AuthContext] Migration error, using old ID for this session');
            firebaseUid = userData.id;
          }
        }
      }

      console.log('[AuthContext] Login successful, final firebaseUid:', firebaseUid);

      // Self-healing: If user is a group leader but groupId is missing, find correct group
      let finalGroupId = userData.groupId;
      let finalGroupName = userData.groupName;
      if (userData.role === 'رئيس المجموعة' && (!finalGroupId || finalGroupId === '')) {
        try {
          const groupsRef = collection(db, 'groups');
          const q = query(groupsRef, where('leader_user_id', '==', firebaseUid || userData.id), limit(1));
          const snap = await getDocs(q);
          if (!snap.empty) {
            const groupData = snap.docs[0].data();
            finalGroupId = snap.docs[0].id;
            finalGroupName = groupData.name || '';
            console.log('[AuthContext] Self-healing (login): Found group for leader:', finalGroupId, finalGroupName);
            
            // Update the user document with correct group_id
            const userDocRef = doc(db, 'system_users', firebaseUid || userData.id);
            await updateDoc(userDocRef, {
              group_id: finalGroupId,
              group_name: finalGroupName,
              updated_at: serverTimestamp(),
            });
          }
        } catch (healError) {
          console.error('[AuthContext] Self-healing (login) failed:', healError);
        }
      }

      // Build SessionUser from data we ALREADY HAVE (no Firestore read needed after Firebase Auth)
      // This avoids "Missing or insufficient permissions" because we're authenticated with NEW UID
      // but the old document still has the OLD ID
      const mustChangePassword = userDocData.must_change_password === true;
      const sessionUser: SessionUser = {
        id: firebaseUid || userData.id,
        uid: firebaseUid || userData.id,
        name: userData.name,
        username: userData.username,
        role: userData.role,
        groupId: finalGroupId,
        groupName: finalGroupName,
        permissions: userData.permissions,
        status: userData.status,
        createdAt: userData.createdAt,
        mustChangePassword,
      };

      setUser(sessionUser);
      setIsLoggingIn(false);
      setGlobalLoading(false);
      return { ok: true, mustChangePassword };
    } catch (error: any) {
      console.error('Login error:', error);
      setIsLoggingIn(false);
      setLoading(false);
      
      let errorMessage = 'حدث خطأ أثناء تسجيل الدخول';
      
      if (error?.code === 'unavailable' || error?.code === 'deadline-exceeded' || error?.message?.includes('network') || error?.message?.includes('offline') || !navigator.onLine) {
        errorMessage = 'تعذر الاتصال بالخادم. تحقق من اتصالك بالإنترنت.';
      } else if (error?.code === 'permission-denied') {
        errorMessage = 'لا يوجد صلاحية للوصول. تواصل مع مدير الصندوق.';
      } else if (error?.code === 'failed-precondition') {
        errorMessage = 'يتطلب النظام فهرساً في قاعدة البيانات. تواصل مع مدير النظام.';
      } else if (error?.message) {
        errorMessage = error.message;
      }
      
      return { ok: false, error: errorMessage };
    }
  };

  const logout = async (): Promise<void> => {
    try {
      await signOut(auth);
    } catch (authError) {
      console.warn('Failed to sign out of Firebase Auth:', authError);
    }
    setUser(null);
  };

  const changePasswordForced = async (newPassword: string): Promise<{ success: boolean; message: string }> => {
    const currentUser = auth.currentUser;
    if (!currentUser) return { success: false, message: 'لا يوجد مستخدم مسجل دخول.' };
    if (newPassword.length < 8) {
      return { success: false, message: 'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل.' };
    }

    try {
      await updatePassword(currentUser, newPassword);

      const { doc, updateDoc, serverTimestamp } = await import('firebase/firestore');
      const { hashPassword } = await import('../services/firestore');

      const newHash = await hashPassword(newPassword);
      await updateDoc(doc(db, 'system_users', currentUser.uid), {
        password_hash: newHash,
        must_change_password: false,
        updated_at: serverTimestamp(),
      });

      setUser(prev => prev ? { ...prev, mustChangePassword: false } : null);

      return { success: true, message: 'تم تغيير كلمة المرور بنجاح.' };
    } catch (error: any) {
      let message = 'فشل تغيير كلمة المرور';
      if (error.code === 'auth/weak-password') message = 'كلمة المرور الجديدة ضعيفة جداً';
      else if (error.code === 'auth/requires-recent-login') message = 'يرجى تسجيل الدخول مرة أخرى ثم المحاولة';
      return { success: false, message };
    }
  };

  const changePassword = async (currentPassword: string, newPassword: string): Promise<{ success: boolean; message: string }> => {
    const currentUser = user;
    if (!currentUser) return { success: false, message: 'لا يوجد مستخدم مسجل دخول.' };
    if (newPassword.length < 8) {
      return { success: false, message: 'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل.' };
    }

    try {
      // Verify current password against Firestore hash
      const { doc: docRef, getDoc } = await import('firebase/firestore');
      const userDoc = await getDoc(docRef(db, 'system_users', currentUser.uid));
      
      if (!userDoc.exists()) {
        return { success: false, message: 'المستخدم غير موجود في قاعدة البيانات.' };
      }

      const userData = userDoc.data();
      const { hashPassword } = await import('../services/firestore');
      const currentHash = await hashPassword(currentPassword);
      
      if (userData.password_hash !== currentHash) {
        return { success: false, message: 'كلمة المرور الحالية غير صحيحة' };
      }

      // 1. FIRST: Re-authenticate with Firebase Auth using current password
      // This ensures the user's current session is valid before changing password
      const migrationEmail = userData.firebase_auth_email || `${currentUser.username.toLowerCase()}@supervision-fund.local`;
      try {
        await signInWithEmailAndPassword(auth, migrationEmail, currentPassword);
      } catch (reauthError: any) {
        // If migration email fails, try base email
        if (reauthError.code === 'auth/user-not-found' || reauthError.code === 'auth/wrong-password' || reauthError.code === 'auth/invalid-credential') {
          try {
            const baseEmail = `${currentUser.username.toLowerCase()}@supervision-fund.local`;
            await signInWithEmailAndPassword(auth, baseEmail, currentPassword);
          } catch (baseError) {
            console.error('[AuthContext] Re-authentication failed:', baseError);
            return { success: false, message: 'فشل التحقق من كلمة المرور الحالية. يرجى تسجيل الدخول مرة أخرى.' };
          }
        } else {
          throw reauthError;
        }
      }

      // 2. SECOND: Update Firebase Auth password (now that we're authenticated)
      try {
        await updatePassword(auth.currentUser!, newPassword);
        console.log('[AuthContext] Firebase Auth password updated successfully');
      } catch (authError: any) {
        console.error('[AuthContext] Failed to update Firebase Auth password:', authError?.code, authError?.message);
        return { success: false, message: 'فشل تحديث كلمة المرور في نظام المصادقة: ' + (authError?.message || 'خطأ غير معروف') };
      }

      // 3. THIRD: Update Firestore password hash (only after Firebase Auth succeeds)
      const newHash = await hashPassword(newPassword);
      const { updateDoc, serverTimestamp } = await import('firebase/firestore');
      
      await updateDoc(docRef(db, 'system_users', currentUser.uid), {
        password_hash: newHash,
        updated_at: serverTimestamp(),
      });

      // 4. FOURTH: Force re-login to refresh session with new password
      await logout();
      return { success: true, message: 'تم تغيير كلمة المرور بنجاح. يرجى تسجيل الدخول مجدداً.' };
    } catch (error: any) {
      console.error('Change password error:', error);
      let message = 'فشل تغيير كلمة المرور';
      if (error?.code === 'permission-denied') message = 'لا يوجد صلاحية لتحديث كلمة المرور';
      else if (error?.code === 'unavailable' || error?.code === 'deadline-exceeded') message = 'تعذر الاتصال بالخادم، تحقق من اتصالك';
      else if (error?.message) message = error.message;
      return { success: false, message };
    }
  };

  const hasPermission = (page: PageId): boolean => {
    if (!user) return false;
    if (user.role === 'مدير الصندوق') return true;
    return user.permissions.includes(page);
  };

  const refreshUser = async (): Promise<void> => {
    const currentUser = auth.currentUser;
    if (currentUser) {
      const userData = await loadUserDataFromFirestore(currentUser.uid);
      setUser(userData);
    }
  };

  return (
    <AuthContext.Provider value={{
      user,
      loading,
      authInitialized,
      isLoggingIn,
      globalLoading,
      setGlobalLoading,
      login,
      logout,
      changePasswordForced,
      changePassword,
      hasPermission,
      refreshUser,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}