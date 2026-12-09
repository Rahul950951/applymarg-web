import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { GoogleGenAI } from "@google/genai";
import fs from "fs";

const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
initializeApp({ credential: cert(serviceAccount) });
const db = getFirestore();

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const VALID_CATEGORIES = [
  "Govt / Sarkari",
  "PSUs",
  "IT & Corporate",
  "Freshers",
  "Internships",
  "Walk-in"
];

const TODAY = new Date().toISOString().split("T")[0];

async function fetchAllCurrentJobsSingleCall() {
  const prompt = `
Today's date is ${TODAY}. List currently active, real, verified recruitment openings across India in a single comprehensive JSON array covering all 6 categories:
1. "Govt / Sarkari" (Central & State Government Sarkari Naukri, SSC, UPSC, Railway, Banking, Teaching, Defence)
2. "PSUs" (ONGC, NTPC, BHEL, IOCL, GAIL, SAIL, BEL, HAL, PGCIL, Coal India, DRDO, ISRO etc.)
3. "IT & Corporate" (Infosys, TCS, Wipro, Accenture, Cognizant, Capgemini, HCL, Amazon, Microsoft, Google, product & service MNCs)
4. "Freshers" (Off-campus drives & entry-level openings strictly for 2024, 2025, 2026 batch freshers in India)
5. "Internships" (Paid internships & summer/winter industrial training openings for students & graduates in India)
6. "Walk-in" (Walk-in interviews & direct recruitment drives happening across Indian cities)

Rules:
1. Provide 4 to 5 distinct openings per category (total ~24 to 30 jobs).
2. Every job MUST have lastDate AFTER ${TODAY} (format YYYY-MM-DD).
3. Use ONLY one of these exact category strings: "Govt / Sarkari", "PSUs", "IT & Corporate", "Freshers", "Internships", "Walk-in".
4. Optimize titles and summaries for Google Search SEO in India (include Role, Organization, Year 2026, Qualification, Location, Apply Online).
5. Provide real official career/notification URLs only.

Return ONLY a valid JSON array (no markdown fences):
[
  {
    "title": "SEO-friendly Job Title with Organization & Year",
    "org": "Official Organization / Company Name",
    "category": "Govt / Sarkari",
    "location": "City, State or Pan India / Remote",
    "qualification": "Required Degree / Diploma / 12th / B.Tech / Any Graduate",
    "totalVacancies": "Number of posts or Multiple Openings",
    "lastDate": "YYYY-MM-DD",
    "salary": "Pay Scale / CTC / Stipend",
    "fee": "Application Fee or Free",
    "selectionProcess": "Written Exam / Coding / Walk-in Interview",
    "summary": "Detailed 3-4 sentence SEO-rich overview covering eligibility, key dates, salary, and application steps.",
    "applyLink": "https://official-apply-or-career-url",
    "seoKeywords": "comma, separated, high, ranking, keywords"
  }
]
`;

  const attempts = [
    { label: "gemini-3.5-flash-lite + Google Search", useSearch: true },
    { label: "gemini-3.5-flash-lite (Standard Fallback)", useSearch: false }
  ];

  for (const attempt of attempts) {
    try {
      console.log(`Attempting single-call research using: ${attempt.label}...`);
      const config = { temperature: 0.2 };
      if (attempt.useSearch) {
        config.tools = [{ googleSearch: {} }];
      }

      const response = await ai.models.generateContent({
        model: "gemini-3.5-flash-lite",
        contents: prompt,
        config
      });

      const rawText = response.text || "[]";
      const jsonMatch = rawText.match(/\[[\s\S]*\]/);
      if (!jsonMatch) {
        console.warn(`No JSON array returned by ${attempt.label}, trying fallback...`);
        continue;
      }
      const parsed = JSON.parse(jsonMatch[0]);
      if (Array.isArray(parsed) && parsed.length > 0) {
        console.log(`Success with ${attempt.label}! Fetched ${parsed.length} jobs.`);
        return parsed;
      }
    } catch (err) {
      console.warn(`${attempt.label} failed: ${err.message}`);
    }
  }
  return [];
}

async function runAgent() {
  console.log(`Starting ApplyMarg Single-Call All-Openings Agent on ${TODAY}...`);
  const jobsCol = db.collection("artifacts").doc("applymarg").collection("public").doc("data").collection("jobs");

  const existingSnap = await jobsCol.get();
  const existingTitles = new Set();
  const allDocIds = [];

  existingSnap.forEach((doc) => {
    const data = doc.data();
    if (data.title) existingTitles.add(data.title.trim().toLowerCase());
    allDocIds.push(doc.id);
  });

  const jobs = await fetchAllCurrentJobsSingleCall();
  let addedCount = 0;

  for (const job of jobs) {
    if (!job.title || !job.applyLink) continue;
    const cat = VALID_CATEGORIES.includes(job.category) ? job.category : "Govt / Sarkari";
    const normalizedTitle = job.title.trim().toLowerCase();

    if (existingTitles.has(normalizedTitle)) {
      console.log(`Skipped duplicate: ${job.title}`);
      continue;
    }

    const docRef = await jobsCol.add({
      ...job,
      category: cat,
      totalVacancies: job.totalVacancies || job.vacancies || "Multiple Openings",
      postedDate: TODAY,
      createdAt: FieldValue.serverTimestamp(),
      source: "ApplyMarg AI Research Agent"
    });

    existingTitles.add(normalizedTitle);
    allDocIds.push(docRef.id);
    addedCount++;
    console.log(`Published [${cat}]: ${job.title}`);
  }

  updateSitemap(allDocIds);
  console.log(`Agent finished! Total new active jobs published: ${addedCount}`);
}

function updateSitemap(jobIds) {
  const staticUrls = [
    { loc: "https://applymarg.web.app/", priority: "1.0" },
    { loc: "https://applymarg.web.app/?category=Govt%20%2F%20Sarkari", priority: "0.9" },
    { loc: "https://applymarg.web.app/?category=PSUs", priority: "0.9" },
    { loc: "https://applymarg.web.app/?category=IT%20%26%20Corporate", priority: "0.9" },
    { loc: "https://applymarg.web.app/?category=Freshers", priority: "0.85" },
    { loc: "https://applymarg.web.app/?category=Internships", priority: "0.85" },
    { loc: "https://applymarg.web.app/?category=Walk-in", priority: "0.85" }
  ];

  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;
  for (const u of staticUrls) {
    xml += `  <url>\n    <loc>${u.loc}</loc>\n    <lastmod>${TODAY}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>${u.priority}</priority>\n  </url>\n`;
  }
  for (const id of jobIds.slice(-250)) {
    xml += `  <url>\n    <loc>https://applymarg.web.app/?job=${id}</loc>\n    <lastmod>${TODAY}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>0.8</priority>\n  </url>\n`;
  }
  xml += `</urlset>`;

  if (fs.existsSync("public")) {
    fs.writeFileSync("public/sitemap.xml", xml, "utf8");
    console.log("Updated public/sitemap.xml.");
  }
}

runAgent();
