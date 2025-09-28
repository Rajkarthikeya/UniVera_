// src/config/gemini.ts
import { ChatMessage } from '../types';
import { db } from './firebase'; // adjust path if required
import { collection, getDocs, limit, query, orderBy } from 'firebase/firestore';

/**
 * Gemini + site-data helper
 * - Fetches some site data (colleges, pgs) from Firestore
 * - Builds a compact summary and injects into the model request
 *
 * NOTE: Keep an eye on token usage. We cap results and make short summaries.
 */

const GEMINI_API_KEY = 'AIzaSyAHqnR-xpv42a6b-2cWHjcsba5RcNDLpW4';
const API_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash-latest:generateContent?key=${GEMINI_API_KEY}`;

// Format chat history into the API shape
const formatChatHistoryForApi = (chatHistory: ChatMessage[]) => {
  return chatHistory.map(message => ({
    role: message.sender === 'user' ? 'user' : 'model',
    parts: [{ text: message.message }],
  }));
};

// Build a concise summary for a list of docs
const buildSummary = (items: any[], typeLabel: string, maxItems = 10) => {
  const slice = items.slice(0, maxItems);
  if (slice.length === 0) return `${typeLabel}: none found.\n`;

  const lines = slice.map((it, idx) => {
    // ensure we only include small fields: name, city/state, notable, avgFee (if exists)
    const name = it.name || it.title || `Unnamed ${typeLabel} ${idx + 1}`;
    const city = it.city || it.location || it.state || 'Unknown location';
    const short = it.brief || it.description || it.note || '';
    // Try to keep the line short
    const fee = it.fee ? ` Fee: ${it.fee}` : '';
    const extra = short ? ` — ${short}` : '';
    return `${idx + 1}. ${name} (${city})${extra}${fee}`;
  });

  return `${typeLabel} (top ${slice.length}):\n` + lines.join('\n') + '\n';
};

// Fetch site data from Firestore
const fetchSiteDataSummary = async () => {
  try {
    // Fetch top (by some order) — adjust ordering if you have rating/priority fields
    const collegesRef = collection(db, 'colleges');
    const pgsRef = collection(db, 'pgs');

    // We will fetch up to 20 each (adjust as needed)
    const colSnap = await getDocs(query(collegesRef, limit(20)));
    const pgSnap = await getDocs(query(pgsRef, limit(20)));

    const colleges = colSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    const pgs = pgSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Build concise summaries
    const collegeSummary = buildSummary(colleges, 'Colleges', 10);
    const pgSummary = buildSummary(pgs, 'PG/Hostels', 10);

    // Also include counts so the model knows data scale
    const meta = `SITE_DATA_COUNTS: colleges=${colleges.length}, pgs=${pgs.length}\n`;

    return meta + collegeSummary + pgSummary;
  } catch (err) {
    console.error('fetchSiteDataSummary error', err);
    return 'SITE_DATA_COUNTS: error-fetching-site-data\n';
  }
};

// System instruction (kept concise)
const systemInstruction = {
  role: 'user',
  parts: [{ 
    text: `You are UniVera, a friendly and helpful AI assistant for a platform that helps students in India find colleges and accommodations (PGs/Hostels).
You must use the SITE_DATA provided in the message labelled "SITE_DATA" to answer user queries about colleges and PGs. Prefer platform data first; only use external sources if asked and indicate that you did so.
Be concise, student-friendly, and always mention when data is from the platform (site data) or external (real-time).`
  }],
};

const systemResponse = {
  role: 'model',
  parts: [{ text: "Hello! I'm UniVera, your AI assistant. How can I help you find the perfect college or accommodation today?" }],
};

// Main function: now fetches site-data and injects it
export const runChat = async (chatHistory: ChatMessage[]): Promise<string> => {
  if (!GEMINI_API_KEY || GEMINI_API_KEY === 'YOUR_API_KEY_HERE') {
    return "Please configure your Gemini API key in `src/config/gemini.ts` to enable the AI chatbot.";
  }

  // 1) Fetch a compact site-data summary
  const siteDataSummary = await fetchSiteDataSummary(); // string

  // 2) Build contents: system -> systemResponse -> SITE_DATA user message -> conversation
  const siteDataMessage = {
    role: 'user',
    parts: [{ text: `SITE_DATA:\n${siteDataSummary}\n\nINSTRUCTIONS: Use the SITE_DATA above to answer user queries. If the user asks for more details about a specific college or PG, return the item id so the client can fetch full record.` }]
  };

  const contents = [
    systemInstruction,
    systemResponse,
    siteDataMessage,
    ...formatChatHistoryForApi(chatHistory)
  ];

  try {
    const response = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ contents }),
    });

    if (!response.ok) {
      const errorBody = await response.json().catch(() => ({}));
      console.error('Gemini API Error:', response.status, errorBody);
      throw new Error(`API request failed with status ${response.status}`);
    }

    const data = await response.json();

    // The generative API shape may vary — this matches what earlier code used
    if (data.candidates && data.candidates.length > 0) {
      return data.candidates[0].content.parts[0].text;
    }

    return "I'm not sure how to respond to that. Could you try asking in a different way?";
  } catch (error) {
    console.error('Failed to fetch from Gemini API:', error);
    throw error;
  }
};
