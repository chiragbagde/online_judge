const express = require("express");
const axios = require("axios");
const testcase = require("../models/TestCase");
const submission = require("../models/Submission");
const verifyToken = require("../verifyToken");
const logger = require("../services/logger");
const jobQueue = require("../services/queue");

const router = express.Router();

router.post("/run", verifyToken, async (req, res) => {
  const { lang = "cpp", code, input } = req.body;

  if (code === undefined) {
    return res.status(400).json({ success: false, error: "Empty code body!" });
  }

  try {
    let output;
      const { data } = await jobQueue.add(async () => await axios.post(
        "https://code-execution-server-owik.onrender.com/api/run",
        { code, input, lang }
      ));

    output = data.output;

    res.status(200).json({ output });
  } catch (e) {
    logger.error(e);
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post("/submit",verifyToken, async (req, res) => {
  const { lang = "cpp", code, p_id, u_id, c_id } = req.body;

  if (code === undefined) {
    return res.status(400).json({ success: false, error: "Empty code body!" });
  }

  try {
    let filtered_testcase = await testcase.find({ p_id });

    const verifyTestCases = async () => {
      const failedTestCases = [];
      const promises = filtered_testcase.map(async (testcase, index) => {
        const input = testcase["input"];
        const output = testcase["output"];

        let outputResult;
        const { data } = await jobQueue.add(async () => await axios.post(
          "https://code-execution-server-owik.onrender.com/api/run",
          { code, input, lang }
        ));

        outputResult = data.output;

        if (outputResult.trim() !== output.trim()) {
          failedTestCases.push({
            index: index + 1,
            expected: output,
            actual: outputResult.trim(),
          });
        }
      });

      await Promise.all(promises);
      return failedTestCases;
    };

    const failedTestCases = await verifyTestCases();

    let submission_body = {
      u_id,
      p_id,
      c_id,
      language: lang,
      solution: code,
      verdict: "failed",
      submitted_at: new Date(),
    };

    if (failedTestCases.length > 0) {
      await submission.create(submission_body);
      return res.status(200).json({
        success: false,
        message: "Some test cases failed!",
        failedTestCases,
      });
    } else {
      await submission.create({
        ...submission_body,
        verdict: "passed",
      });

      return res
        .status(200)
        .json({ success: true, message: "All test cases passed!" });
    }
  } catch (error) {
    logger.error(error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

const parsePagination = (req) => ({
  page: Math.max(1, parseInt(req.query.page) || 1),
  limit: Math.min(100, Math.max(1, parseInt(req.query.limit) || 20)),
});

const countsByKey = (rows) =>
  rows.reduce((acc, row) => {
    acc[row._id || "unknown"] = row.count;
    return acc;
  }, {});

// Submission history for a user, newest first.
// Optional filters: ?verdict=passed|failed, ?p_id=<problem>, ?page=&limit=
router.get("/submissions/user/:u_id", verifyToken, async (req, res) => {
  try {
    const { u_id } = req.params;
    const { page, limit } = parsePagination(req);

    const filter = { u_id };
    if (req.query.verdict) filter.verdict = req.query.verdict;
    if (req.query.p_id) filter.p_id = req.query.p_id;

    const [submissions, total] = await Promise.all([
      submission
        .find(filter)
        .sort({ submitted_at: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      submission.countDocuments(filter),
    ]);

    res.status(200).json({ submissions, total, page, limit });
  } catch (error) {
    logger.error("Error fetching user submissions:", error.message);
    res.status(500).json({ success: false, error: "Internal Server Error" });
  }
});

// Submission history for a problem, newest first.
router.get("/submissions/problem/:p_id", verifyToken, async (req, res) => {
  try {
    const { p_id } = req.params;
    const { page, limit } = parsePagination(req);

    const filter = { p_id };
    if (req.query.verdict) filter.verdict = req.query.verdict;
    if (req.query.u_id) filter.u_id = req.query.u_id;

    const [submissions, total] = await Promise.all([
      submission
        .find(filter)
        .sort({ submitted_at: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      submission.countDocuments(filter),
    ]);

    res.status(200).json({ submissions, total, page, limit });
  } catch (error) {
    logger.error("Error fetching problem submissions:", error.message);
    res.status(500).json({ success: false, error: "Internal Server Error" });
  }
});

// Aggregate submission stats for a user: totals, acceptance rate, solved
// problem count, and breakdowns by verdict and language.
router.get("/submissions/stats/:u_id", verifyToken, async (req, res) => {
  try {
    const { u_id } = req.params;

    const [byVerdictRows, byLanguageRows, solvedProblems] = await Promise.all([
      submission.aggregate([
        { $match: { u_id } },
        { $group: { _id: "$verdict", count: { $sum: 1 } } },
      ]),
      submission.aggregate([
        { $match: { u_id } },
        { $group: { _id: "$language", count: { $sum: 1 } } },
      ]),
      submission.distinct("p_id", { u_id, verdict: "passed" }),
    ]);

    const byVerdict = countsByKey(byVerdictRows);
    const totalSubmissions = Object.values(byVerdict).reduce((a, b) => a + b, 0);
    const passed = byVerdict.passed || 0;

    res.status(200).json({
      u_id,
      totalSubmissions,
      passed,
      failed: byVerdict.failed || 0,
      acceptanceRate: totalSubmissions
        ? Math.round((passed / totalSubmissions) * 100)
        : 0,
      solvedProblems: solvedProblems.length,
      byVerdict,
      byLanguage: countsByKey(byLanguageRows),
    });
  } catch (error) {
    logger.error("Error fetching submission stats:", error.message);
    res.status(500).json({ success: false, error: "Internal Server Error" });
  }
});

module.exports = router;