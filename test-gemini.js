require('dotenv').config();
const { GoogleGenerativeAI } = require('@google/generative-ai');

async function test() {
    console.log("Kunci yang terbaca:", process.env.GEMINI_API_KEY);
    try {
        const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
        const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });
        const result = await model.generateContent("Halo, apakah kamu aktif?");
        console.log("Respon AI:", result.response.text());
    } catch (err) {
        console.error("Error Detail:", err);
    }
}
test();