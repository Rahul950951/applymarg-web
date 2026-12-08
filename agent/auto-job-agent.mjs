import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { GoogleGenAI } from "@google/genai";
import fs from "fs";

// 1. Initialize Firebase Admin SDK
const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
initializeApp({ credential: cert(serviceAccount) });
const db = getFirestore();

// 2. Initialize Gemini AI with Google Search Grounding
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const CATEGORIES = [
  "Govt / Sarkari",
  "IT & Corporate",
  "Freshers",
  "Internships",
  "Walk-in",
];

const TODAY = new Date().toISOString().split("T")[0];

async function fetchSEOJobsForCategory(category) {
  const prompt = `
Today's date is ${TODAY}. Search Google for 2 real, currently active, verified recruitment notifications in India for the category: "${category}".
Rules:
1. Only include jobs whose last date to apply is AFTER ${TODAY} (or ongoing/open).
2. Write SEO-optimized titles and descriptions using high-search-volume keywords in India (e.g., "Recruitment 2026", "Apply Online", "Eligibility", "Salary", "Walk-in Drive", "Off Campus").
3. Provide real official career/notification URLs (no fake links).

Return ONLY a valid JSON array with exact keys (no markdown fences):
[
  {
    "title": "SEO-friendly Job Title with Year & Role",
    "org": "Official Organization / Company Name",
    "category": "${category}",
    "location": "City, State or Pan India / Remote",
    "qualification": "Required Degree / Diploma / 12th / B.Tech etc.",
    "vacancies": "Number of posts or Multiple Openings",
    "lastDate": "YYYY-MM-DD",
    "salary": "Pay Scale / CTC / Stipend if available",
    "fee": "Application Fee details or Free",
    "selectionProcess": "Written Exam / Interview / Coding Round",
    "summary": "Detailed 3-4 sentence SEO-rich overview including key dates, eligibility, and how to apply.",
    "applyLink": "https://official-apply-or-career-url",
    "seoKeywords": "comma, separated, high, ranking, keywords"
  }
]
`;

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: prompt,
    config: {
      tools: [{ googleSearch: {} }],
      temperature: 0.2,
    },
  });

  const rawText = response.text || "[]";
  const jsonMatch = rawText.match(/\[[\s\S]*\]/);
  if (!jsonMatch) return [];
  return JSON.parse(jsonMatch[0]);
}

async function runAgent() {
  console.log(`Starting ApplyMarg AI Job Agent on ${TODAY}...`);
  const jobsCol = db
    .collection("artifacts")
    .doc("applymarg")
    .collection("public")
    .doc("data")
    .collection("jobs");

  // Load existing job titles to prevent duplicates
  const existingSnap = await jobsCol.get();
  const existingTitles = new Set();
  const allDocIds = [];

  existingSnap.forEach((doc) => {
    const data = doc.data();
    if (data.title) existingTitles.add(data.title.trim().toLowerCase());
    allDocIds.push(doc.id);
  });

  let addedCount = 0;

  for (const category of CATEGORIES) {
    console.log(`Researching 2 latest jobs for: ${category}...`);
    try {
      const jobs = await fetchSEOJobsForCategory(category);
      for (const job of jobs) {
        if (!job.title || !job.applyLink) continue;
        const normalizedTitle = job.title.trim().toLowerCase();

        if (existingTitles.has(normalizedTitle)) {
          console.log(`Skipped duplicate: ${job.title}`);
          continue;
        }

        const docRef = await jobsCol.add({
          ...job,
          postedDate: TODAY,
          createdAt: FieldValue.serverTimestamp(),
          source: "ApplyMarg AI Research Agent",
        });

        existingTitles.add(normalizedTitle);
        allDocIds.push(docRef.id);
        addedCount++;
        console.log(`Published [${category}]: ${job.title}`);
      }
    } catch (err) {
      console.error(`Error fetching category ${category}:`, err.message);
    }
  }

  // Update public/sitemap.xml with deep links for faster Google indexing
  updateSitemap(allDocIds);
  console.log(`Agent finished! Total new jobs published today: ${addedCount}`);
}

function updateSitemap(jobIds) {
  const staticUrls = [
    { loc: "https://applymarg.web.app/", priority: "1.0" },
    {
      loc: "https://applymarg.web.app/?category=Govt%20%2F%20Sarkari",
      priority: "0.9",
    },
    {
      loc: "https://applymarg.web.app/?category=IT%20%26%20Corporate",
      priority: "0.9",
    },
    { loc: "https://applymarg.web.app/?category=Freshers", priority: "0.85" },
    {
      loc: "https://applymarg.web.app/?category=Internships",
      priority: "0.85",
    },
    { loc: "https://applymarg.web.app/?category=Walk-in", priority: "0.85" },
  ];

  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;
  for (const u of staticUrls) {
    xml += `  <url>\n    <loc>${u.loc}</loc>\n    <lastmod>${TODAY}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>${u.priority}</priority>\n  </url>\n`;
  }
  for (const id of jobIds.slice(-100)) {
    xml += `  <url>\n    <loc>https://applymarg.web.app/?job=${id}</loc>\n    <lastmod>${TODAY}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>0.8</priority>\n  </url>\n`;
  }
  xml += `</urlset>`;

  if (fs.existsSync("public")) {
    fs.writeFileSync("public/sitemap.xml", xml, "utf8");
    console.log("Updated public/sitemap.xml with latest job deep links.");
  }
}

runAgent();
