import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { GoogleGenAI } from "@google/genai";
import fs from "fs";

const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
initializeApp({ credential: cert(serviceAccount) });
const db = getFirestore();

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const CATEGORIES = [
  { name: "Govt / Sarkari", queryHint: "Latest Central and State Government Sarkari Naukri notifications in India" },
  { name: "PSUs", queryHint: "Latest PSU recruitment notifications in India (ONGC, NTPC, BHEL, IOCL, GAIL, SAIL, BEL, HAL, PGCIL, Coal India etc.)" },
  { name: "IT & Corporate", queryHint: "Latest MNC and IT company job openings in India (Infosys, TCS, Wipro, Accenture, Cognizant, Capgemini, HCL, Amazon, Microsoft, Google etc.)" },
  { name: "Freshers", queryHint: "Latest Off-Campus drives and entry-level jobs strictly for Freshers (2024, 2025, 2026 batch) in India" },
  { name: "Internships", queryHint: "Latest paid internships and summer/winter industrial training openings for students and graduates in India" },
  { name: "Walk-in", queryHint: "Latest Walk-in interviews and direct recruitment drives happening this week across major Indian cities" }
];

const TODAY = new Date().toISOString().split("T")[0];

async function fetchAllCurrentJobs(catObj) {
  const prompt = `
Today's date is ${TODAY}. Search Google thoroughly and list ALL currently active, real, verified recruitment openings in India matching:
Category: "${catObj.name}" (${catObj.queryHint}).

Rules:
1. Do NOT restrict to just 2 jobs—return as many real, currently open notifications/drives as available right now (aim for 5 to 8 distinct active openings if available).
2. Every job MUST be currently open with lastDate AFTER ${TODAY} (or ongoing walk-in/rolling hiring).
3. Optimize titles and summaries for Google Search SEO in India (include Role, Organization, Year 2026, Qualification, Location, Apply Online).
4. Provide real official career/notification URLs only.

Return ONLY a valid JSON array (no markdown fences):
[
  {
    "title": "SEO-friendly Job Title with Organization & Year",
    "org": "Official Organization / Company Name",
    "category": "${catObj.name}",
    "location": "City, State or Pan India / Remote",
    "qualification": "Required Degree / Diploma / 12th / B.Tech / Any Graduate",
    "vacancies": "Number of posts or Multiple Openings",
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

  const response = await ai.models.generateContent({
    model: "gemini-3.5-flash-lite",
    contents: prompt,
    config: {
      tools: [{ googleSearch: {} }],
      temperature: 0.2
    }
  });

  const rawText = response.text || "[]";
  const jsonMatch = rawText.match(/\[[\s\S]*\]/);
  if (!jsonMatch) return [];
  return JSON.parse(jsonMatch[0]);
}

async function runAgent() {
  console.log(`Starting ApplyMarg All-Current-Openings Agent on ${TODAY}...`);
  const jobsCol = db.collection("artifacts").doc("applymarg").collection("public").doc("data").collection("jobs");

  const existingSnap = await jobsCol.get();
  const existingTitles = new Set();
  const allDocIds = [];

  existingSnap.forEach((doc) => {
    const data = doc.data();
    if (data.title) existingTitles.add(data.title.trim().toLowerCase());
    allDocIds.push(doc.id);
  });

  let addedCount = 0;

  for (const catObj of CATEGORIES) {
    console.log(`Researching all current openings for: ${catObj.name}...`);
    try {
      const jobs = await fetchAllCurrentJobs(catObj);
      for (const job of jobs) {
        if (!job.title || !job.applyLink) continue;
        const normalizedTitle = job.title.trim().toLowerCase();

        if (existingTitles.has(normalizedTitle)) {
          console.log(`Skipped duplicate: ${job.title}`);
          continue;
        }

        const docRef = await jobsCol.add({
          ...job,
          category: catObj.name,
          postedDate: TODAY,
          createdAt: FieldValue.serverTimestamp(),
          source: "ApplyMarg AI Research Agent"
        });

        existingTitles.add(normalizedTitle);
        allDocIds.push(docRef.id);
        addedCount++;
        console.log(`Published [${catObj.name}]: ${job.title}`);
      }
    } catch (err) {
      console.error(`Error fetching category ${catObj.name}:`, err.message);
    }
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
