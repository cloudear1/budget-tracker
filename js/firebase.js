// Firebase setup. This config is not a secret: it only tells the page which
// Firebase project to talk to. Access is controlled by firestore.rules.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  signOut, deleteUser, EmailAuthProvider, reauthenticateWithCredential, updatePassword,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  getFirestore, doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch,
  onSnapshot, query, where, serverTimestamp, arrayUnion, disableNetwork, enableNetwork,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyBayg0P8o-9MOM-BneW7Xbg9i8YIrrl3CA",
  authDomain: "budget-d7bfb.firebaseapp.com",
  projectId: "budget-d7bfb",
  storageBucket: "budget-d7bfb.firebasestorage.app",
  messagingSenderId: "84980365697",
  appId: "1:84980365697:web:dff5a9c3286e20e5525080",
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

export const fb = {
  onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut,
  deleteUser, EmailAuthProvider, reauthenticateWithCredential, updatePassword,
  doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch, onSnapshot,
  query, where, serverTimestamp, arrayUnion, disableNetwork, enableNetwork,
};
