import { useState, useEffect, useRef } from "react";
import "./App.css";
import ReactMarkdown from "react-markdown";
import * as pdfjsLib from "pdfjs-dist";
import mammoth from "mammoth";
import JSZip from "jszip";
import {
  uploadMaterialToCloud,
  loadMaterialsFromCloud,
  deleteMaterialFromCloud,
  deleteSubjectMaterialsFromCloud,
} from "./materialsCloud";
import { loadStudyHubDataFromCloud, saveStudyHubDataToCloud } from "./studyhubCloudSync";
import { supabase } from "./supabase";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

const API = "https://studyhub-w8ty.onrender.com/api";
const KEYS = {
  progress: "studyhub_progress",
  planner: "studyhub_planner",
  theme: "studyhub_theme",
  subjects: "studyhub_subjects",
  artifacts: "studyhub_artifacts",
  xp: "studyhub_xp",
  streak: "studyhub_streak",
  goal: "studyhub_daily_goal",
  studyDays: "studyhub_study_days",
};

function getSavedData(key, fallback) {
  try {
    const saved = localStorage.getItem(key);
    return saved !== null ? JSON.parse(saved) : fallback;
  } catch {
    return fallback;
  }
}

function createId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function today() {
  return new Date().toLocaleDateString("en-CA");
}

async function extractText(file) {
  const extension = file.name.split(".").pop().toLowerCase();

  if (extension === "txt") return await file.text();

  if (extension === "pdf") {
    const buffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
    let text = "";

    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      text += content.items.map((item) => item.str).join(" ") + "\n\n";
    }

    return text;
  }

  if (extension === "docx") {
    const buffer = await file.arrayBuffer();
    const result = await mammoth.extractRawText({ arrayBuffer: buffer });
    return result.value;
  }

  if (extension === "pptx") {
    const buffer = await file.arrayBuffer();
    const zip = await JSZip.loadAsync(buffer);
    let text = "";

    const slides = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .sort((a, b) => {
        const na = parseInt(a.match(/slide(\d+)/)[1]);
        const nb = parseInt(b.match(/slide(\d+)/)[1]);
        return na - nb;
      });

    for (const slide of slides) {
      const xml = await zip.files[slide].async("text");
      const doc = new DOMParser().parseFromString(xml, "text/xml");
      const elements = doc.getElementsByTagName("a:t");

      for (let i = 0; i < elements.length; i++) {
        text += elements[i].textContent + " ";
      }

      text += "\n\n";
    }

    return text;
  }

  throw new Error(`Unsupported file type: ${extension}`);
}

function normalizeAnswer(answer) {
  return String(answer ?? "")
    .trim()
    .toLowerCase()
    .replace(/[.,!?;:]+$/g, "")
    .replace(/\s+/g, " ");
}

function isCorrectAnswer(userAnswer, correctAnswer) {
  return normalizeAnswer(userAnswer) === normalizeAnswer(correctAnswer);
}

function App({ onLogout }) {
  const [page, setPage] = useState("Home");
  const [noteMakerFiles, setNoteMakerFiles] = useState([]);
  const [noteMakerStyle, setNoteMakerStyle] = useState("short");
  const [noteMakerLoading, setNoteMakerLoading] = useState(false);
  const [noteMakerError, setNoteMakerError] = useState("");
  const [noteMakerResult, setNoteMakerResult] = useState("");
  const [noteMakerProvider, setNoteMakerProvider] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [profileNameInput, setProfileNameInput] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMessage, setProfileMessage] = useState("");
  const [accountEmail, setAccountEmail] = useState("");
  const [accountUID, setAccountUID] = useState("");
  const [feedbackCategory, setFeedbackCategory] = useState("General Feedback");
  const [feedbackSubject, setFeedbackSubject] = useState("");
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [feedbackNotice, setFeedbackNotice] = useState("");
  const [feedbackItems, setFeedbackItems] = useState([]);
  const [feedbackFilter, setFeedbackFilter] = useState("All");
  const ADMIN_UID = "be493e8b-de87-4769-bc1f-4c50e92d3d0a";
  const [profileAvatar, setProfileAvatar] = useState("");
  const [avatarUploadMessage, setAvatarUploadMessage] = useState("");
  const builtInAvatars = ["🐱", "🐶", "🦊", "🐼", "🐸", "🐰", "🐻", "🐯", "🦁", "🐨", "🐷", "🐵", "🦄", "🐙", "👾", "🤖", "🌻", "🌈", "⭐", "🎮", "🚀", "🍀", "🍓", "🦋"];

  useEffect(() => {
    async function loadProfile() {
      const { data, error } = await supabase.auth.getUser();
      if (error) { console.error("Profile loading error:", error); return; }
      const user = data?.user;
      const name = user?.user_metadata?.display_name || "";
      setDisplayName(name);
      setProfileNameInput(name);
      setAccountEmail(user?.email || "");
      setAccountUID(user?.id || "");
      setProfileAvatar(user?.user_metadata?.profile_avatar || "");
    }
    loadProfile();
  }, []);

  async function saveProfileName() {
    const cleaned = profileNameInput.trim();
    if (!cleaned) { setProfileMessage("Please enter a display name."); return; }
    setProfileSaving(true); setProfileMessage("");
    try {
      const { data, error } = await supabase.auth.updateUser({ data: { display_name: cleaned, profile_avatar: profileAvatar } });
      if (error) throw error;
      const savedName = data.user?.user_metadata?.display_name || cleaned;
      setDisplayName(savedName); setProfileNameInput(savedName);
      setProfileMessage("Display name updated successfully!");
    } catch (error) { setProfileMessage(error.message || "Unable to update display name."); }
    finally { setProfileSaving(false); }
  }

  // SUBJECTS
  const [subjects, setSubjects] = useState(() =>
    getSavedData(KEYS.subjects, [
      {
        id: "default",
        name: "General",
        color: "#16a34a",
        createdAt: today(),
      },
    ]),
  );

  const [activeSubject, setActiveSubject] = useState("default");
  const [subjectInput, setSubjectInput] = useState("");
  const [subjectColor, setSubjectColor] = useState("#16a34a");

  // MATERIALS
  const [files, setFiles] = useState([]);
const [combinedText, setCombinedText] = useState("");
const [fileLoading, setFileLoading] = useState(false);
const [fileError, setFileError] = useState("");
const [cloudLoading, setCloudLoading] = useState(true);
const [cloudDataLoading, setCloudDataLoading] = useState(true);
const [cloudSyncStatus, setCloudSyncStatus] = useState("loading");
const [cloudHydrated, setCloudHydrated] = useState(false);

  // REVIEWERconst [files, setFiles] = useState([]);
  const [reviewer, setReviewer] = useState("");
  const [reviewerLoading, setReviewerLoading] = useState(false);
  const [reviewerProvider, setReviewerProvider] = useState("");

  // FLASHCARDS
  const [flashcards, setFlashcards] = useState([]);
  const [flashcardLoading, setFlashcardLoading] = useState(false);
  const [flashcardProvider, setFlashcardProvider] = useState("");
  const [currentCard, setCurrentCard] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [cardMastery, setCardMastery] = useState({});
  const [flashcardSourcesBySubject, setFlashcardSourcesBySubject] = useState({});
  const [sourceSelectionsByTool, setSourceSelectionsByTool] = useState({});

  // QUIZZES
  const [quiz, setQuiz] = useState([]);
  const [quizLoading, setQuizLoading] = useState(false);
  const [quizProvider, setQuizProvider] = useState("");
  const [quizType, setQuizType] = useState("mixed");
  const [quizCount, setQuizCount] = useState("10");
  const [quizDifficulty, setQuizDifficulty] = useState("mixed");
  const [quizExamMode, setQuizExamMode] = useState(false);
  const [quizTimeLimit, setQuizTimeLimit] = useState("10");
  const [quizTimer, setQuizTimer] = useState(0);
  const [quizIndex, setQuizIndex] = useState(0);
  const [quizAnswers, setQuizAnswers] = useState({});
  const [quizSubmitted, setQuizSubmitted] = useState(false);
  const [quizFinished, setQuizFinished] = useState(false);
  const [quizHints, setQuizHints] = useState({});
  const [showHint, setShowHint] = useState(false);

  // AI CHAT
  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [chatLoading, setChatLoading] = useState(false);
  const chatEndRef = useRef(null);

  // PLANNER
  const [plannerTasks, setPlannerTasks] = useState(() =>
    getSavedData(KEYS.planner, []),
  );
  const [taskInput, setTaskInput] = useState("");
  const [taskDate, setTaskDate] = useState(today());

  // PROGRESS
  const [progress, setProgress] = useState(() =>
    getSavedData(KEYS.progress, {
      reviewers: 0,
      cardsStudied: 0,
      quizHistory: [],
      activities: [],
    }),
  );

  // GAMIFICATION
  const [xp, setXP] = useState(() => getSavedData(KEYS.xp, 0));
  const [studyDays, setStudyDays] = useState(() =>
    getSavedData(KEYS.studyDays, []),
  );
  const [streak, setStreak] = useState(() =>
    getSavedData(KEYS.streak, 0),
  );
  const [dailyGoal, setDailyGoal] = useState(() =>
    getSavedData(KEYS.goal, 3),
  );
  const [goalInput, setGoalInput] = useState(String(dailyGoal));

  // SAVED ARTIFACTS
  const [artifacts, setArtifacts] = useState(() =>
    getSavedData(KEYS.artifacts, []),
  );

  // THEME / BACKEND
  const [darkMode, setDarkMode] = useState(() =>
    getSavedData(KEYS.theme, false),
  );
  const [health, setHealth] = useState("checking");
  const [aiProviderStatus, setAiProviderStatus] = useState(null);

  useEffect(() => {
    checkBackend();
    const interval = setInterval(checkBackend, 30000);
    return () => clearInterval(interval);
  }, []);

  // LOAD ACCOUNT DATA AND MATERIALS FROM SUPABASE ON APP START
  useEffect(() => {
    loadCloudAccountData();
    loadCloudMaterials();
  }, []);

  async function loadCloudAccountData() {
    setCloudDataLoading(true);
    try {
      const cloudData = await loadStudyHubDataFromCloud();
      if (cloudData) {
        if (Array.isArray(cloudData.subjects) && cloudData.subjects.length) setSubjects(cloudData.subjects);
        if (Array.isArray(cloudData.artifacts)) setArtifacts(cloudData.artifacts);
        if (Array.isArray(cloudData.plannerTasks)) setPlannerTasks(cloudData.plannerTasks);
        if (cloudData.progress && typeof cloudData.progress === "object") setProgress(cloudData.progress);
        if (typeof cloudData.xp === "number") setXP(cloudData.xp);
        if (Array.isArray(cloudData.studyDays)) setStudyDays(cloudData.studyDays);
        if (typeof cloudData.streak === "number") setStreak(cloudData.streak);
        if (typeof cloudData.dailyGoal === "number") {
          setDailyGoal(cloudData.dailyGoal);
          setGoalInput(String(cloudData.dailyGoal));
        }
        if (typeof cloudData.darkMode === "boolean") setDarkMode(cloudData.darkMode);
      }
      setCloudSyncStatus("synced");
    } catch (error) {
      console.error("StudyHub cloud data loading error:", error);
      setCloudSyncStatus("offline");
    } finally {
      setCloudDataLoading(false);
      setCloudHydrated(true);
    }
  }

  async function loadCloudMaterials() {
    setCloudLoading(true);
    try {
      const cloudFiles = await loadMaterialsFromCloud();
      setFiles((previous) => {
        const localOnly = previous.filter((file) => !file.cloud);
        return [...localOnly, ...cloudFiles];
      });
    } catch (error) {
      console.error("Cloud material loading error:", error);
      setFileError("Failed to load cloud materials: " + error.message);
    } finally {
      setCloudLoading(false);
    }
  }

  useEffect(() => {
    localStorage.setItem(KEYS.subjects, JSON.stringify(subjects));
  }, [subjects]);

  useEffect(() => {
    localStorage.setItem(KEYS.progress, JSON.stringify(progress));
  }, [progress]);

  useEffect(() => {
    localStorage.setItem(KEYS.planner, JSON.stringify(plannerTasks));
  }, [plannerTasks]);

  useEffect(() => {
    localStorage.setItem(KEYS.artifacts, JSON.stringify(artifacts));
  }, [artifacts]);

  useEffect(() => {
    localStorage.setItem(KEYS.theme, JSON.stringify(darkMode));
  }, [darkMode]);

  useEffect(() => {
    localStorage.setItem(KEYS.xp, JSON.stringify(xp));
  }, [xp]);

  useEffect(() => {
    localStorage.setItem(KEYS.streak, JSON.stringify(streak));
  }, [streak]);

  useEffect(() => {
    localStorage.setItem(KEYS.studyDays, JSON.stringify(studyDays));
  }, [studyDays]);

  useEffect(() => {
    localStorage.setItem(KEYS.goal, JSON.stringify(dailyGoal));
  }, [dailyGoal]);

  // CLOUD SYNC: SUBJECTS, SAVED STUDY CONTENT, PLANNER, PROGRESS, XP AND SETTINGS
  useEffect(() => {
    if (!cloudHydrated || cloudDataLoading) return;
    const payload = {
      subjects, artifacts, plannerTasks, progress, xp, studyDays, streak, dailyGoal, darkMode,
      schemaVersion: 1,
    };
    setCloudSyncStatus("saving");
    const timeout = setTimeout(() => {
      saveStudyHubDataToCloud(payload)
        .then(() => setCloudSyncStatus("synced"))
        .catch((error) => {
          console.error("StudyHub cloud sync error:", error);
          setCloudSyncStatus("offline");
        });
    }, 800);
    return () => clearTimeout(timeout);
  }, [cloudHydrated, cloudDataLoading, subjects, artifacts, plannerTasks, progress, xp, studyDays, streak, dailyGoal, darkMode]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages]);

  // QUIZ TIMER
  useEffect(() => {
    if (!quizExamMode || quizFinished || quiz.length === 0) return;

    if (quizTimer <= 0) {
      if (quizTimer === 0 && quizExamMode) finishQuiz(true);
      return;
    }

    const timer = setTimeout(() => {
      setQuizTimer((previous) => previous - 1);
    }, 1000);

    return () => clearTimeout(timer);
  }, [quizTimer, quizExamMode, quizFinished, quiz.length]);

  // SUBJECT FILES CHANGE
  useEffect(() => {
    const text = files
      .filter((file) => file.status === "ready")
      .map((file) => `FILE: ${file.name}\n${file.text}`)
      .join("\n\n");

    setCombinedText(text);
  }, [files]);

  async function checkBackend() {
    try {
      const response = await fetch(`${API}/health`);
      if (!response.ok) {
        setHealth("offline");
        setAiProviderStatus(null);
        return;
      }
      const data = await response.json();
      setHealth("online");
      setAiProviderStatus(data.providerDetails || null);
    } catch {
      setHealth("offline");
      setAiProviderStatus(null);
    }
  }

  // GAMIFICATION ACTIVITY
  function recordStudyActivity(message, earnedXP = 10) {
    setXP((previous) => previous + earnedXP);

    setStudyDays((previous) => {
      const updated = [...previous];
      if (!updated.includes(today())) updated.push(today());
      return updated;
    });

    setProgress((previous) => ({
      ...previous,
      activities: [
        {
          id: createId(),
          message,
          date: new Date().toLocaleString(),
          subject: activeSubject,
        },
        ...previous.activities,
      ].slice(0, 50),
    }));

    calculateStreak();
  }

  function calculateStreak() {
    setStudyDays((previous) => {
      const updated = [...previous];
      if (!updated.includes(today())) updated.push(today());

      let count = 0;
      const dates = [...updated].sort().reverse();

      let current = new Date();
      current.setHours(0, 0, 0, 0);

      const currentDay = current.toLocaleDateString("en-CA");
      const yesterday = new Date(current);
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayDay = yesterday.toLocaleDateString("en-CA");

      if (!dates.includes(currentDay) && !dates.includes(yesterdayDay)) {
        setStreak(0);
        return updated;
      }

      if (!dates.includes(currentDay)) {
        current.setDate(current.getDate() - 1);
      }

      while (true) {
        const dateString = current.toLocaleDateString("en-CA");
        if (!dates.includes(dateString)) break;
        count++;
        current.setDate(current.getDate() - 1);
      }

      setStreak(count);
      return updated;
    });
  }

  useEffect(() => {
    calculateStreak();
  }, []);

  function addActivity(message) {
    setProgress((previous) => ({
      ...previous,
      activities: [
        {
          id: createId(),
          message,
          date: new Date().toLocaleString(),
          subject: activeSubject,
        },
        ...previous.activities,
      ].slice(0, 50),
    }));
  }

  // SUBJECT MANAGEMENT
  function createSubject() {
    if (!subjectInput.trim()) return;

    const subject = {
      id: createId(),
      name: subjectInput.trim(),
      color: subjectColor,
      createdAt: today(),
    };

    setSubjects((previous) => [...previous, subject]);
    setActiveSubject(subject.id);
    setSubjectInput("");
    setPage("My Materials");
    recordStudyActivity("Created a subject", 15);
  }

  async function deleteSubject(id) {
    if (id === "default") {
      alert("The General subject cannot be deleted.");
      return;
    }

    const confirmed = window.confirm(
      "Delete this subject? Its saved study content and uploaded materials will also be removed.",
    );

    if (!confirmed) return;

    try {
      await deleteSubjectMaterialsFromCloud(id);

      setFiles((previous) =>
        previous.filter((file) => file.subjectId !== id),
      );

      setSubjects((previous) => previous.filter((s) => s.id !== id));
      setArtifacts((previous) => previous.filter((a) => a.subjectId !== id));

      if (activeSubject === id) setActiveSubject("default");
    } catch (error) {
      alert("Failed to delete subject materials: " + error.message);
    }
  }

  function renameSubject(id) {
    const subject = subjects.find((s) => s.id === id);
    if (!subject) return;

    const name = window.prompt("New subject name:", subject.name);
    if (!name || !name.trim()) return;

    setSubjects((previous) =>
      previous.map((s) => (s.id === id ? { ...s, name: name.trim() } : s)),
    );
  }

  const activeSubjectData = subjects.find((s) => s.id === activeSubject);

  const subjectArtifacts = artifacts.filter(
    (artifact) => artifact.subjectId === activeSubject,
  );

  // FILE MANAGEMENT
  function addFiles(event) {
    const selectedFiles = Array.from(event.target.files || []);
    if (!selectedFiles.length) return;

    setFileError("");

    const allowed = ["pdf", "docx", "pptx", "txt"];

    const validFiles = selectedFiles.filter((file) =>
      allowed.includes(file.name.split(".").pop().toLowerCase()),
    );

    if (validFiles.length !== selectedFiles.length) {
      setFileError("Only PDF, DOCX, PPTX, and TXT files are supported.");
    }

    const newFiles = validFiles.map((file) => ({
      id: createId(),
      subjectId: activeSubject,
      file,
      name: file.name,
      text: "",
      status: "pending",
    }));

    setFiles((previous) => [...previous, ...newFiles]);
    event.target.value = "";
    processFiles(newFiles);
  }

  async function processFiles(newFiles) {
    setFileLoading(true);
    setFileError("");

    for (const item of newFiles) {
      try {
        const text = await extractText(item.file);

        const extractedFile = {
          ...item,
          text,
          status: text.trim() ? "ready" : "empty",
        };

        setFiles((previous) =>
          previous.map((file) =>
            file.id === item.id ? extractedFile : file,
          ),
        );

        // Upload readable files to Supabase so they are available on other devices.
        if (text.trim()) {
          try {
            const cloudRecord = await uploadMaterialToCloud(extractedFile);

            setFiles((previous) =>
              previous.map((file) =>
                file.id === item.id
                  ? {
                      ...extractedFile,
                      id: cloudRecord.id,
                      cloud: true,
                    }
                  : file,
              ),
            );
          } catch (cloudError) {
            console.error("Cloud upload failed:", cloudError);
            setFileError(
              `${item.name} was extracted but failed to upload to cloud: ${cloudError.message}`,
            );
          }
        }
      } catch (error) {
        setFiles((previous) =>
          previous.map((file) =>
            file.id === item.id
              ? { ...file, text: "", status: "error" }
              : file,
          ),
        );

        setFileError(
          `Failed to read ${item.name}: ${error.message || "Unknown error"}`,
        );
      }
    }

    setFileLoading(false);
  }

  async function removeFile(id) {
    const file = files.find((item) => item.id === id);
    if (!file) return;

    try {
      if (file.cloud) {
        await deleteMaterialFromCloud(id);
      }

      setFiles((previous) => previous.filter((item) => item.id !== id));
    } catch (error) {
      alert("Failed to delete material: " + error.message);
    }
  }

  async function clearFiles() {
    const filesToDelete = files.filter(
      (file) => file.subjectId === activeSubject,
    );

    try {
      for (const file of filesToDelete) {
        if (file.cloud) {
          await deleteMaterialFromCloud(file.id);
        }
      }

      setFiles((previous) =>
        previous.filter((file) => file.subjectId !== activeSubject),
      );

      setFileError("");
      setReviewer("");
      setFlashcards([]);
      setQuiz([]);
      setChatMessages([]);
    } catch (error) {
      alert("Failed to clear materials: " + error.message);
    }
  }

  const subjectFiles = files.filter(
    (file) => file.subjectId === activeSubject,
  );

  const readyFiles = subjectFiles.filter((file) => file.status === "ready");

  const currentText = subjectFiles
    .filter((file) => file.status === "ready")
    .map((file) => `FILE: ${file.name}\n${file.text}`)
    .join("\n\n");

  // SOURCE SELECTIONS FOR REVIEWER, QUIZ AND AI TUTOR
  function getToolSelectedIds(tool) {
    const key = `${tool}-${activeSubject}`;
    return Object.prototype.hasOwnProperty.call(sourceSelectionsByTool, key)
      ? sourceSelectionsByTool[key]
      : readyFiles.map((file) => file.id);
  }

  function getToolSelectedFiles(tool) {
    const ids = getToolSelectedIds(tool);
    return readyFiles.filter((file) => ids.includes(file.id));
  }

  function getToolSourceText(tool) {
    return getToolSelectedFiles(tool)
      .map((file) => `FILE: ${file.name}\\n${file.text}`)
      .join("\\n\\n");
  }

  function toggleToolSource(tool, fileId) {
    const key = `${tool}-${activeSubject}`;
    setSourceSelectionsByTool((previous) => {
      const current = Object.prototype.hasOwnProperty.call(previous, key)
        ? previous[key]
        : readyFiles.map((file) => file.id);
      const updated = current.includes(fileId)
        ? current.filter((id) => id !== fileId)
        : [...current, fileId];
      return { ...previous, [key]: updated };
    });
  }

  function selectAllToolSources(tool) {
    const key = `${tool}-${activeSubject}`;
    setSourceSelectionsByTool((previous) => ({
      ...previous,
      [key]: readyFiles.map((file) => file.id),
    }));
  }

  function clearToolSources(tool) {
    const key = `${tool}-${activeSubject}`;
    setSourceSelectionsByTool((previous) => ({ ...previous, [key]: [] }));
  }

  function renderToolSourceSelector(tool, title) {
    const selectedFiles = getToolSelectedFiles(tool);
    const selectedIds = getToolSelectedIds(tool);
    return (
      <div className="section-card flashcard-source-selector">
        <div className="section-header">
          <h2>📚 Choose {title} Sources</h2>
          <span>{selectedFiles.length} of {readyFiles.length} selected</span>
        </div>
        <p>Select the files you want the AI to use for {title.toLowerCase()}.</p>
        <div className="source-selection-actions">
          <button className="secondary-button" onClick={() => selectAllToolSources(tool)}>Select All</button>
          <button className="secondary-button" onClick={() => clearToolSources(tool)}>Clear Selection</button>
        </div>
        <div className="file-list flashcard-source-list">
          {readyFiles.map((file) => (
            <label className="file-item flashcard-source-item" key={file.id}>
              <div className="file-item-info">
                <span className="file-icon">📄</span>
                <div>
                  <strong>{file.name}</strong>
                  <small>{file.text.length.toLocaleString()} characters{file.cloud ? " • ☁ Cloud Saved" : ""}</small>
                </div>
              </div>
              <input
                type="checkbox"
                checked={selectedIds.includes(file.id)}
                onChange={() => toggleToolSource(tool, file.id)}
                aria-label={`Use ${file.name} for ${title}`}
              />
            </label>
          ))}
        </div>
      </div>
    );
  }

  // FLASHCARD SOURCE SELECTION (independent from other study tools)
  const flashcardSelectedIds = Object.prototype.hasOwnProperty.call(
    flashcardSourcesBySubject, activeSubject
  )
    ? flashcardSourcesBySubject[activeSubject]
    : readyFiles.map((file) => file.id);

  const flashcardSelectedFiles = readyFiles.filter((file) =>
    flashcardSelectedIds.includes(file.id)
  );

  const flashcardSourceText = flashcardSelectedFiles
    .map((file) => `FILE: ${file.name}\n${file.text}`)
    .join("\n\n");

  function toggleFlashcardSource(fileId) {
    setFlashcardSourcesBySubject((previous) => {
      const current = Object.prototype.hasOwnProperty.call(previous, activeSubject)
        ? previous[activeSubject]
        : readyFiles.map((file) => file.id);
      const updated = current.includes(fileId)
        ? current.filter((id) => id !== fileId)
        : [...current, fileId];
      return { ...previous, [activeSubject]: updated };
    });
  }

  function selectAllFlashcardSources() {
    setFlashcardSourcesBySubject((previous) => ({
      ...previous,
      [activeSubject]: readyFiles.map((file) => file.id),
    }));
  }

  function clearFlashcardSources() {
    setFlashcardSourcesBySubject((previous) => ({
      ...previous,
      [activeSubject]: [],
    }));
  }

  // AI REQUESTS
  async function requestAI(endpoint, body) {
    const response = await fetch(`${API}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(data.error || data.message || "AI request failed.");
    }

    return data;
  }

  // SAVE STUDY CONTENT
  function saveArtifact(type, title, content) {
    const artifact = {
      id: createId(),
      subjectId: activeSubject,
      type,
      title,
      content,
      date: new Date().toLocaleString(),
      createdAt: today(),
    };

    setArtifacts((previous) => [artifact, ...previous]);
    recordStudyActivity(`Saved ${type}`, 10);
  }

  function openArtifact(artifact) {
    if (artifact.type === "Reviewer") {
      setReviewer(artifact.content);
      setPage("Reviewer");
    }

    if (artifact.type === "Flashcards") {
      setFlashcards(artifact.content);
      setCurrentCard(0);
      setFlipped(false);
      setPage("Flashcards");
    }

    if (artifact.type === "Quiz") {
      setQuiz(artifact.content);
      setQuizIndex(0);
      setQuizAnswers({});
      setQuizSubmitted(false);
      setQuizFinished(false);
      setPage("Quizzes");
    }
  }

  function deleteArtifact(id) {
    setArtifacts((previous) => previous.filter((a) => a.id !== id));
  }

  // REVIEWER
  async function generateReviewer() {
    const reviewerSourceText = getToolSourceText("reviewer");
    if (!reviewerSourceText.trim()) {
      alert("Please select at least one material for your reviewer.");
      return;
    }

    setReviewerLoading(true);
    setReviewer("");
    setPage("Reviewer");

    try {
      const data = await requestAI("/generate-reviewer", {
        text: reviewerSourceText,
      });

      const content =
        data.reviewer ||
        data.content ||
        data.result ||
        data.text ||
        data.generatedText ||
        "";

      setReviewer(content);
      setReviewerProvider(data.provider || "AI");

      setProgress((previous) => ({
        ...previous,
        reviewers: previous.reviewers + 1,
      }));

      recordStudyActivity("Generated a study reviewer", 20);
    } catch (error) {
      setReviewer(`**Error:** ${error.message}`);
    }

    setReviewerLoading(false);
  }

  function saveReviewer() {
    if (!reviewer) return;
    saveArtifact("Reviewer", `${activeSubjectData?.name || "Subject"} Reviewer`, reviewer);
  }

  // FLASHCARDS
  async function generateFlashcards() {
    if (!readyFiles.length) {
      alert("Upload and extract study materials first.");
      return;
    }
    if (!flashcardSourceText.trim()) {
      alert("Please select at least one material for your flashcards.");
      return;
    }

    setFlashcardLoading(true);
    setFlashcards([]);
    setPage("Flashcards");

    try {
      const data = await requestAI("/generate-flashcards", {
        text: flashcardSourceText,
      });

      let cards = data.flashcards || data.cards || data.result || [];

      if (typeof cards === "string") {
        try {
          cards = JSON.parse(cards);
        } catch {
          cards = [];
        }
      }

      if (!Array.isArray(cards)) cards = [];

      setFlashcards(cards);
      setFlashcardProvider(data.provider || "AI");
      setCurrentCard(0);
      setFlipped(false);
      setCardMastery({});

      recordStudyActivity("Generated flashcards", 20);
    } catch (error) {
      alert(`Flashcard generation failed: ${error.message}`);
    }

    setFlashcardLoading(false);
  }

  function cardQuestion(card) {
    return card.question ?? card.front ?? card.term ?? card.prompt ?? "Question unavailable";
  }

  function cardAnswer(card) {
    return card.answer ?? card.back ?? card.definition ?? card.explanation ?? "Answer unavailable";
  }

  function flipCard() {
    setFlipped((previous) => !previous);
  }

  function markCard(status) {
    const cardId = `${activeSubject}-${currentCard}`;

    setCardMastery((previous) => ({
      ...previous,
      [cardId]: status,
    }));

    setProgress((previous) => ({
      ...previous,
      cardsStudied: previous.cardsStudied + 1,
    }));

    recordStudyActivity(
      status === "known" ? "Mastered a flashcard" : "Practiced a difficult flashcard",
      status === "known" ? 5 : 3,
    );

    if (currentCard < flashcards.length - 1) {
      setCurrentCard((previous) => previous + 1);
      setFlipped(false);
    } else {
      alert("You've reached the last card!");
    }
  }

  function nextCard() {
    if (!flashcards.length) return;
    setCurrentCard((previous) => (previous === flashcards.length - 1 ? 0 : previous + 1));
    setFlipped(false);
  }

  function previousCard() {
    if (!flashcards.length) return;
    setCurrentCard((previous) => (previous === 0 ? flashcards.length - 1 : previous - 1));
    setFlipped(false);
  }

  function shuffleCards() {
    setFlashcards((previous) => {
      const shuffled = [...previous];

      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }

      return shuffled;
    });

    setCurrentCard(0);
    setFlipped(false);
  }

  function reviewDifficultCards() {
    const difficult = flashcards.filter((_, index) => {
      return cardMastery[`${activeSubject}-${index}`] !== "known";
    });

    if (!difficult.length) {
      alert("All cards are marked as known!");
      return;
    }

    setFlashcards(difficult);
    setCurrentCard(0);
    setFlipped(false);
  }

  function saveFlashcards() {
    if (!flashcards.length) return;
    saveArtifact("Flashcards", `${activeSubjectData?.name || "Subject"} Flashcards`, flashcards);
  }

  // QUIZZES
  async function generateQuiz() {
    const quizSourceText = getToolSourceText("quiz");
    if (!quizSourceText.trim()) {
      alert("Please select at least one material for your quiz.");
      return;
    }

    setQuizLoading(true);
    setQuiz([]);
    setQuizAnswers({});
    setQuizIndex(0);
    setQuizSubmitted(false);
    setQuizFinished(false);
    setQuizHints({});
    setShowHint(false);
    setPage("Quizzes");

    const seconds = Math.max(1, Number(quizTimeLimit)) * 60;
    setQuizTimer(seconds);

    try {
      const data = await requestAI("/generate-quiz", {
        text: quizSourceText,
        settings: {
          count: Number(quizCount),
          type: quizType,
          difficulty: quizDifficulty,
        },
      });

      let questions = data.questions || data.quiz || data.result || [];

      if (typeof questions === "string") {
        try {
          const parsed = JSON.parse(questions);
          questions = parsed.questions || parsed;
        } catch {
          questions = [];
        }
      }

      if (!Array.isArray(questions)) questions = [];

      setQuiz(questions);
      setQuizProvider(data.provider || "AI");

      if (!questions.length) {
        alert("The AI did not return questions. Please try again.");
      } else {
        recordStudyActivity("Generated an AI quiz", 20);
      }
    } catch (error) {
      alert(`Quiz generation failed: ${error.message}`);
    }

    setQuizLoading(false);
  }

  function setQuizAnswer(answer) {
    if (quizSubmitted) return;

    setQuizAnswers((previous) => ({
      ...previous,
      [quizIndex]: answer,
    }));
  }

  function getCorrectAnswer(question) {
    return question.correctAnswer ?? question.answer ?? question.correct ?? "";
  }

  function getQuestionType(question) {
    return String(question.type || "multiple-choice")
      .toLowerCase()
      .replace(/\s+/g, "-");
  }

  function getQuestionOptions(question) {
    const options = question.options || question.choices || [];

    if (Array.isArray(options)) {
      return options.map((option) =>
        typeof option === "object"
          ? option.text || option.label || option.value || ""
          : String(option),
      );
    }

    if (typeof options === "object") return Object.values(options);

    return [];
  }

  function checkCurrentAnswer() {
    setQuizSubmitted(true);
    setShowHint(false);
  }

  function nextQuizQuestion() {
    setQuizSubmitted(false);
    setShowHint(false);

    if (quizIndex < quiz.length - 1) {
      setQuizIndex((previous) => previous + 1);
    } else {
      finishQuiz();
    }
  }

  function calculateQuizScore() {
    return quiz.reduce(
      (score, question, index) =>
        score +
        (isCorrectAnswer(quizAnswers[index], getCorrectAnswer(question)) ? 1 : 0),
      0,
    );
  }

  function finishQuiz(timedOut = false) {
    if (quizFinished) return;

    const score = calculateQuizScore();

    setQuizFinished(true);

    const historyItem = {
      id: createId(),
      subjectId: activeSubject,
      subjectName: activeSubjectData?.name || "General",
      score,
      total: quiz.length,
      percentage: quiz.length ? Math.round((score / quiz.length) * 100) : 0,
      difficulty: quizDifficulty,
      examMode: quizExamMode,
      date: new Date().toLocaleString(),
      timedOut,
    };

    setProgress((previous) => ({
      ...previous,
      quizHistory: [historyItem, ...previous.quizHistory].slice(0, 100),
    }));

    recordStudyActivity(
      timedOut ? "Finished timed quiz" : "Finished a quiz",
      30 + score * 2,
    );
  }

  function restartQuiz() {
    setQuizAnswers({});
    setQuizIndex(0);
    setQuizSubmitted(false);
    setQuizFinished(false);
    setShowHint(false);
    setQuizHints({});
    setQuizTimer(Math.max(1, Number(quizTimeLimit)) * 60);
  }

  function saveQuiz() {
    if (!quiz.length) return;
    saveArtifact("Quiz", `${activeSubjectData?.name || "Subject"} Quiz`, quiz);
  }

  // AI CHAT
  async function sendChat() {
    const question = chatInput.trim();

    if (!question || chatLoading) return;

    const chatSourceText = getToolSourceText("tutor");
    if (!chatSourceText.trim()) {
      alert("Please select at least one material for the AI Tutor.");
      return;
    }

    setChatMessages((previous) => [
      ...previous,
      { role: "user", content: question },
    ]);

    setChatInput("");
    setChatLoading(true);

    try {
      const data = await requestAI("/study-chat", {
        text: chatSourceText,
        question,
        history: chatMessages.slice(-8),
      });

      const answer =
        data.response || data.answer || data.message || data.content || data.result || "";

      setChatMessages((previous) => [
        ...previous,
        {
          role: "assistant",
          content: answer,
          provider: data.provider || "AI",
        },
      ]);

      recordStudyActivity("Used AI Study Tutor", 5);
    } catch (error) {
      setChatMessages((previous) => [
        ...previous,
        {
          role: "assistant",
          content: `Sorry, I encountered an error: ${error.message}`,
        },
      ]);
    }

    setChatLoading(false);
  }

  // PLANNER
  function addTask() {
    if (!taskInput.trim()) return;

    const task = {
      id: createId(),
      subjectId: activeSubject,
      title: taskInput.trim(),
      date: taskDate,
      completed: false,
      createdAt: new Date().toLocaleString(),
    };

    setPlannerTasks((previous) => [task, ...previous]);
    setTaskInput("");
    recordStudyActivity("Added a study planner task", 5);
  }

  function toggleTask(id) {
    setPlannerTasks((previous) =>
      previous.map((task) =>
        task.id === id
          ? { ...task, completed: !task.completed }
          : task,
      ),
    );
  }

  function deleteTask(id) {
    setPlannerTasks((previous) => previous.filter((task) => task.id !== id));
  }

  const completedTasks = plannerTasks.filter((task) => task.completed).length;

  // RESET
  function resetProgress() {
    if (!window.confirm("Reset your progress, XP, streak and quiz history?")) return;

    setProgress({
      reviewers: 0,
      cardsStudied: 0,
      quizHistory: [],
      activities: [],
    });

    setXP(0);
    setStreak(0);
    setStudyDays([]);
  }


  // FEEDBACK
  const isFeedbackAdmin = accountUID === ADMIN_UID && ADMIN_UID !== "PASTE_ADMIN_UID_HERE";

  async function loadFeedback() {
    setFeedbackLoading(true);
    try {
      let query = supabase.from("studyhub_feedback").select("*").order("created_at", { ascending: false });
      if (!isFeedbackAdmin) query = query.eq("user_id", accountUID);
      const { data, error } = await query;
      if (error) throw error;
      setFeedbackItems(data || []);
    } catch (error) {
      setFeedbackNotice(error.message || "Unable to load feedback.");
    } finally { setFeedbackLoading(false); }
  }

  useEffect(() => { if (accountUID && page === "Feedback") loadFeedback(); }, [accountUID, page]);

  async function submitFeedback() {
    if (!feedbackSubject.trim() || !feedbackMessage.trim()) { setFeedbackNotice("Please complete the subject and message."); return; }
    setFeedbackLoading(true); setFeedbackNotice("");
    try {
      const { error } = await supabase.from("studyhub_feedback").insert({
        user_id: accountUID, display_name: displayName || accountEmail, email: accountEmail,
        category: feedbackCategory, subject: feedbackSubject.trim(), message: feedbackMessage.trim(),
      });
      if (error) throw error;
      setFeedbackSubject(""); setFeedbackMessage("");
      setFeedbackNotice("Feedback submitted successfully!");
      await loadFeedback();
    } catch (error) { setFeedbackNotice(error.message || "Feedback could not be submitted."); }
    finally { setFeedbackLoading(false); }
  }

  async function updateFeedbackStatus(id, status) {
    try {
      const { error } = await supabase.from("studyhub_feedback").update({ status }).eq("id", id);
      if (error) throw error;
      await loadFeedback();
    } catch (error) { setFeedbackNotice(error.message || "Status update failed."); }
  }

  async function deleteFeedback(id) {
    if (!window.confirm("Delete this feedback permanently?")) return;
    try {
      const { error } = await supabase.from("studyhub_feedback").delete().eq("id", id);
      if (error) throw error;
      await loadFeedback();
    } catch (error) { setFeedbackNotice(error.message || "Delete failed."); }
  }

  function renderFeedback() {
    const visibleFeedback = feedbackFilter === "All" ? feedbackItems : feedbackItems.filter(item => item.status === feedbackFilter);
    return (
      <div className="page-content studyhub-feedback-page">
        <div className="welcome-section"><h1>{isFeedbackAdmin ? "Feedback Inbox 💡" : "Feedback 💡"}</h1><p>{isFeedbackAdmin ? "Review feedback submitted by StudyHub users." : "Report a bug, suggest a feature, or share your thoughts."}</p></div>
        {!isFeedbackAdmin && <div className="section-card feedback-form-card">
          <h2>Send Feedback</h2>
          <label>Category</label><select value={feedbackCategory} onChange={e => setFeedbackCategory(e.target.value)}><option>Bug Report</option><option>Suggestion</option><option>General Feedback</option></select>
          <label>Subject</label><input value={feedbackSubject} maxLength={120} onChange={e => setFeedbackSubject(e.target.value)} placeholder="Briefly describe your feedback"/>
          <label>Message</label><textarea rows={5} maxLength={5000} value={feedbackMessage} onChange={e => setFeedbackMessage(e.target.value)} placeholder="Tell us more..."/>
          <button className="primary-button" disabled={feedbackLoading} onClick={submitFeedback}>{feedbackLoading ? "Submitting..." : "Submit Feedback"}</button>
          {feedbackNotice && <p className="feedback-notice">{feedbackNotice}</p>}
        </div>}
        <div className="section-card feedback-list-card">
          <div className="section-header"><h2>{isFeedbackAdmin ? "Submitted Feedback" : "My Feedback"}</h2>{isFeedbackAdmin && <select value={feedbackFilter} onChange={e => setFeedbackFilter(e.target.value)}><option>All</option><option>Pending</option><option>Reviewed</option><option>Resolved</option></select>}</div>
          {feedbackLoading && <p>Loading feedback...</p>}
          {!feedbackLoading && visibleFeedback.length === 0 && <p>No feedback to display yet.</p>}
          {visibleFeedback.map(item => <article className="feedback-item" key={item.id}>
            <div className="feedback-item-top"><span className="feedback-category">{item.category}</span><span className={`feedback-status status-${(item.status || "Pending").toLowerCase()}`}>{item.status || "Pending"}</span></div>
            <h3>{item.subject}</h3><p className="feedback-message-text">{item.message}</p>
            <small>{item.display_name || item.email || "Student"}{item.email && item.display_name ? ` • ${item.email}` : ""} • {item.created_at ? new Date(item.created_at).toLocaleString() : ""}</small>
            {isFeedbackAdmin && <div className="feedback-admin-actions"><label>Status</label><select value={item.status || "Pending"} onChange={e => updateFeedbackStatus(item.id, e.target.value)}><option>Pending</option><option>Reviewed</option><option>Resolved</option></select><button className="secondary-button" onClick={() => deleteFeedback(item.id)}>Delete</button></div>}
          </article>)}
          {!isFeedbackAdmin && feedbackNotice && <p className="feedback-notice">{feedbackNotice}</p>}
        </div>
      </div>
    );
  }

  // NAVIGATION
  const navigation = [
    { name: "Home", icon: "🏠" },
    { name: "My Materials", icon: "📚" },
    { name: "AI Note Maker", icon: "✨" },
    { name: "Reviewer", icon: "📝" },
    { name: "Flashcards", icon: "🃏" },
    { name: "Quizzes", icon: "🎯" },
    { name: "AI Tutor", icon: "💬" },
    { name: "Study Planner", icon: "📅" },
    { name: "Study Progress", icon: "📈" },
    { name: "Profile", icon: "👤" },
    { name: "Feedback", icon: "💡" },
  ];

  const level = Math.floor(xp / 100) + 1;
  const levelXP = xp % 100;
  const goalActivities = progress.activities.filter(
    (activity) => new Date(activity.date).toLocaleDateString() === new Date().toLocaleDateString(),
  ).length;

  // HOME
  function renderHome() {
    const subjectQuizHistory = progress.quizHistory.filter(
      (item) => item.subjectId === activeSubject,
    );

    const average = subjectQuizHistory.length
      ? Math.round(
          subjectQuizHistory.reduce((sum, item) => sum + item.percentage, 0) /
            subjectQuizHistory.length,
        )
      : 0;

    return (
      <div className="page-content">
        <div className="welcome-section">
          <h1>Welcome back{displayName ? `, ${displayName}` : " to StudyHub"}! 👋</h1>
          <p>Learn smarter, stay organized, and reach your study goals.</p>
        </div>

        <div className="section-card subject-selector-card">
          <div className="section-header">
            <h2>📚 Your Subjects</h2>
            <button className="primary-button" onClick={() => setPage("My Materials")}>
              Manage Subjects
            </button>
          </div>

          <div className="subject-grid">
            {subjects.map((subject) => (
              <button
                key={subject.id}
                className={`subject-card ${activeSubject === subject.id ? "selected-subject" : ""}`}
                style={{ borderTop: `4px solid ${subject.color}` }}
                onClick={() => {
                  setActiveSubject(subject.id);
                  setPage("My Materials");
                }}
              >
                <span className="subject-icon">📘</span>
                <strong>{subject.name}</strong>
                <small>
                  {files.filter((f) => f.subjectId === subject.id).length} files
                </small>
              </button>
            ))}
          </div>
        </div>

        <div className="dashboard-cards">
          <div className="dashboard-card">
            <div className="dashboard-card-icon">📚</div>
            <h3>Materials</h3>
            <div className="dashboard-number">
              {files.filter((f) => f.status === "ready").length}
            </div>
            <p>Files extracted</p>
          </div>

          <div className="dashboard-card">
            <div className="dashboard-card-icon">📝</div>
            <h3>Reviewers</h3>
            <div className="dashboard-number">{progress.reviewers}</div>
            <p>Generated</p>
          </div>

          <div className="dashboard-card">
            <div className="dashboard-card-icon">🃏</div>
            <h3>Cards</h3>
            <div className="dashboard-number">{progress.cardsStudied}</div>
            <p>Reviewed</p>
          </div>

          <div className="dashboard-card">
            <div className="dashboard-card-icon">🎯</div>
            <h3>Quizzes</h3>
            <div className="dashboard-number">{progress.quizHistory.length}</div>
            <p>Completed</p>
          </div>
        </div>

        <div className="dashboard-cards">
          <div className="dashboard-card gamification-card">
            <div className="dashboard-card-icon">⚡</div>
            <h3>Experience</h3>
            <div className="dashboard-number">{xp} XP</div>
            <p>Level {level}</p>
            <div className="xp-progress">
              <div className="xp-progress-fill" style={{ width: `${levelXP}%` }} />
            </div>
            <small>{levelXP}/100 XP to next level</small>
          </div>

          <div className="dashboard-card">
            <div className="dashboard-card-icon">🔥</div>
            <h3>Study Streak</h3>
            <div className="dashboard-number">{streak}</div>
            <p>Consecutive days</p>
          </div>

          <div className="dashboard-card">
            <div className="dashboard-card-icon">📅</div>
            <h3>Daily Goal</h3>
            <div className="dashboard-number">
              {goalActivities}/{dailyGoal}
            </div>
            <p>Activities today</p>
          </div>

          <div className="dashboard-card">
            <div className="dashboard-card-icon">📊</div>
            <h3>Quiz Average</h3>
            <div className="dashboard-number">{average}%</div>
            <p>{activeSubjectData?.name || "General"}</p>
          </div>
        </div>

        <div className="section-card">
          <h2>Daily Study Goal</h2>
          <div className="daily-goal-display">
            <div className="daily-goal-progress">
              <div
                className="daily-goal-fill"
                style={{
                  width: `${Math.min(100, (goalActivities / Math.max(1, dailyGoal)) * 100)}%`,
                }}
              />
            </div>
            <strong>
              {Math.min(goalActivities, dailyGoal)} / {dailyGoal} activities
            </strong>
          </div>

          <label className="setting-label">
            Change your daily goal
            <input
              type="number"
              min="1"
              max="50"
              value={goalInput}
              onChange={(event) => setGoalInput(event.target.value)}
            />
          </label>

          <button
            className="primary-button"
            onClick={() => {
              const value = Math.max(1, Math.min(50, Number(goalInput) || 1));
              setDailyGoal(value);
              setGoalInput(String(value));
            }}
          >
            Update Goal
          </button>
        </div>

        <div className="section-card">
          <h2>Quick Start</h2>
          <p>Upload materials to generate your personalized study tools.</p>
          <button className="primary-button" onClick={() => setPage("My Materials")}>
            Open Materials
          </button>
        </div>

        <div className="section-card">
          <h2>Study Tools</h2>

          <div className="tool-grid">
            {navigation.slice(2).map((item) => (
              <button
                className="tool-card"
                key={item.name}
                onClick={() => setPage(item.name)}
              >
                <span>{item.icon}</span>
                <strong>{item.name}</strong>
                <small>Open tool</small>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // MATERIALS
  function renderMaterials() {
    return (
      <div className="page-content">
        <h1>My Materials 📚</h1>
        <p>Organize your notes, modules, reviewers, and learning tools.</p>

        <div className="section-card">
          <h2>Subjects</h2>

          <div className="subject-grid">
            {subjects.map((subject) => (
              <div
                key={subject.id}
                className={`subject-card ${activeSubject === subject.id ? "selected-subject" : ""}`}
                style={{ borderTop: `4px solid ${subject.color}` }}
              >
                <button
                  className="subject-select-button"
                  onClick={() => setActiveSubject(subject.id)}
                >
                  <span>📘</span>
                  <strong>{subject.name}</strong>
                  <small>
                    {files.filter((f) => f.subjectId === subject.id).length} files
                  </small>
                </button>

                <div className="subject-actions">
                  <button onClick={() => renameSubject(subject.id)} title="Rename">✏️</button>
                  <button onClick={() => deleteSubject(subject.id)} title="Delete">🗑️</button>
                </div>
              </div>
            ))}
          </div>

          <div className="create-subject">
            <h3>Create Subject</h3>

            <input
              className="planner-input"
              value={subjectInput}
              onChange={(event) => setSubjectInput(event.target.value)}
              placeholder="Enter subject name..."
              onKeyDown={(event) => event.key === "Enter" && createSubject()}
            />

            <label className="setting-label">
              Subject Color
              <input
                type="color"
                value={subjectColor}
                onChange={(event) => setSubjectColor(event.target.value)}
              />
            </label>

            <button
              className="primary-button"
              onClick={createSubject}
              disabled={!subjectInput.trim()}
            >
              + Create Subject
            </button>
          </div>
        </div>

        <div className="section-card active-subject-banner">
          <span>📘</span>
          <div>
            <small>Currently selected</small>
            <h2>{activeSubjectData?.name || "General"}</h2>
          </div>
        </div>

        <div className="upload-box">
          <label className="upload-label">
            <span className="upload-icon">📁</span>
            <strong>Click to upload files</strong>
            <small>PDF, DOCX, PPTX, and TXT</small>
            <input
              type="file"
              multiple
              accept=".pdf,.docx,.pptx,.txt"
              onChange={addFiles}
              hidden
            />
          </label>
        </div>

        {cloudLoading && (
          <div className="loading-message">
            <span className="loading-spinner" />
            Loading your cloud materials...
          </div>
        )}

        {fileLoading && (
          <div className="loading-message">
            <span className="loading-spinner" />
            Extracting your files...
          </div>
        )}

        {fileError && <div className="error-message">{fileError}</div>}

        {subjectFiles.length > 0 && (
          <div className="section-card">
            <div className="section-header">
              <h2>Your Files ({subjectFiles.length})</h2>
              <button className="secondary-button" onClick={clearFiles}>
                Clear Subject Files
              </button>
            </div>

            <div className="file-list">
              {subjectFiles.map((file) => (
                <div className="file-item" key={file.id}>
                  <div className="file-item-info">
                    <span className="file-icon">📄</span>
                    <div>
                      <strong>{file.name}</strong>
                      <small>
                        {file.status === "ready"
                          ? `${file.text.length.toLocaleString()} characters`
                          : file.status === "error"
                            ? "Extraction failed"
                            : file.status === "empty"
                              ? "No readable text"
                              : "Processing..."}
                        {file.cloud ? " • ☁ Cloud Saved" : ""}
                      </small>
                    </div>
                  </div>

                  <span className={`file-status ${file.status}`}>
                    {file.status}
                  </span>

                  <button className="delete-button" onClick={() => removeFile(file.id)}>
                    ✕
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {currentText && (
          <>
            <div className="section-card">
              <h2>Text Preview</h2>
              <div className="text-preview">
                {currentText.slice(0, 3000)}
                {currentText.length > 3000 && "..."}
              </div>
              <small>{currentText.length.toLocaleString()} characters</small>
            </div>

            <div className="section-card">
              <h2>Generate Study Tools</h2>

              <div className="tool-grid">
                <button className="tool-card" onClick={generateReviewer}>
                  <span>📝</span>
                  <strong>Reviewer</strong>
                </button>

                <button className="tool-card" onClick={generateFlashcards}>
                  <span>🃏</span>
                  <strong>Flashcards</strong>
                </button>

                <button className="tool-card" onClick={() => setPage("Quizzes")}>
                  <span>🎯</span>
                  <strong>Quiz</strong>
                </button>

                <button className="tool-card" onClick={() => setPage("AI Tutor")}>
                  <span>💬</span>
                  <strong>AI Tutor</strong>
                </button>
              </div>
            </div>
          </>
        )}

        <div className="section-card">
          <h2>Saved Study Content</h2>

          {subjectArtifacts.length === 0 && (
            <div className="empty-state">
              <span>📂</span>
              <p>Saved reviewers, flashcards and quizzes will appear here.</p>
            </div>
          )}

          {subjectArtifacts.map((artifact) => (
            <div className="history-item" key={artifact.id}>
              <div className="history-info">
                <strong>{artifact.title}</strong>
                <small>{artifact.type} • {artifact.date}</small>
              </div>

              <div className="artifact-actions">
                <button className="primary-button" onClick={() => openArtifact(artifact)}>
                  Open
                </button>
                <button className="delete-button" onClick={() => deleteArtifact(artifact.id)}>
                  ✕
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // REVIEWER

  // AI NOTE MAKER
  async function handleNoteMakerFiles(event) {
    const selected = Array.from(event.target.files || []);
    event.target.value = "";
    if (!selected.length) return;
    setNoteMakerError("");
    const allowed = ["pdf", "docx", "pptx", "txt"];
    const valid = selected.filter((file) => allowed.includes(file.name.split(".").pop().toLowerCase()));
    if (valid.length !== selected.length) setNoteMakerError("Only PDF, DOCX, PPTX, and TXT files are supported. Unsupported files were skipped.");
    const oversized = valid.filter((file) => file.size > 15 * 1024 * 1024);
    if (oversized.length) setNoteMakerError((previous) => [previous, `${oversized.map((f) => f.name).join(", ")} exceed the 15 MB per-file limit.`].filter(Boolean).join(" "));
    const safe = valid.filter((file) => file.size <= 15 * 1024 * 1024);
    setNoteMakerFiles((previous) => [...previous, ...safe].slice(0, 5));
  }

  async function generateNoteMakerNotes() {
    if (!noteMakerFiles.length) { setNoteMakerError("Please upload at least one file first."); return; }
    setNoteMakerLoading(true); setNoteMakerError(""); setNoteMakerResult("");
    try {
      const extracted = await Promise.all(noteMakerFiles.map(async (file) => ({ name: file.name, text: await extractText(file) })));
      const text = extracted.map((item) => `SOURCE FILE: ${item.name}\n\n${item.text}`).join("\n\n---\n\n");
      const result = await requestAI("/generate-notes", { text, style: noteMakerStyle });
      setNoteMakerResult(result.notes || ""); setNoteMakerProvider(result.provider || "");
      recordStudyActivity("Generated study notes", 10);
    } catch (error) { setNoteMakerError(error.message || "Unable to generate notes."); }
    finally { setNoteMakerLoading(false); }
  }

  function saveNoteMakerNotes() {
    if (!noteMakerResult.trim()) return;
    saveArtifact("Notes", `${activeSubjectData?.name || "Subject"} Study Notes`, noteMakerResult);
    setNoteMakerError("Notes saved to your StudyHub subject!");
  }

  function downloadNoteMakerNotes() {
    if (!noteMakerResult) return;
    const blob = new Blob([noteMakerResult], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = "StudyHub-Study-Notes.md"; link.click();
    URL.revokeObjectURL(url);
  }

  async function copyNoteMakerNotes() {
    try { await navigator.clipboard.writeText(noteMakerResult); setNoteMakerError("Notes copied to clipboard!"); }
    catch { setNoteMakerError("Clipboard access failed. You can select and copy the notes manually."); }
  }

  function renderNoteMaker() {
    const styles = [
      { value: "short", label: "Short & Concise Notes", desc: "Condensed bullet points, only essential information." },
      { value: "detailed", label: "Detailed Reviewer", desc: "Organized sections with explanations and examples." },
      { value: "terms", label: "Key Terms & Definitions", desc: "Important vocabulary and concise definitions." },
      { value: "handwritten", label: "Handwritten-style Notes", desc: "Easy-to-copy outline with headings and bullet points." },
    ];
    return (
      <div className="dashboard note-maker-page">
        <div className="note-maker-heading"><div className="note-maker-icon">✨</div><div><p className="note-maker-eyebrow">AI STUDY TOOL</p><h1>AI Note Maker</h1><p>Upload your school files and turn them into organized notes for studying.</p></div></div>
        <div className="note-maker-panel">
          <label className="note-maker-upload"><input type="file" accept=".pdf,.docx,.pptx,.txt" multiple onChange={handleNoteMakerFiles}/><span className="note-maker-upload-icon">📂</span><strong>Choose your files</strong><span>PDF, DOCX, PPTX or TXT • Up to 5 files • 15 MB each</span><small>Click to browse files</small></label>
          {noteMakerFiles.length > 0 && <div className="note-maker-files"><div className="note-maker-files-title"><strong>Selected files ({noteMakerFiles.length})</strong><button onClick={() => setNoteMakerFiles([])}>Clear all</button></div>{noteMakerFiles.map((file, index) => <div className="note-maker-file" key={`${file.name}-${index}`}><span>📄</span><div><strong>{file.name}</strong><small>{(file.size / 1024 / 1024).toFixed(2)} MB</small></div><button aria-label={`Remove ${file.name}`} onClick={() => setNoteMakerFiles((previous) => previous.filter((_, i) => i !== index))}>×</button></div>)}</div>}
          <div className="note-maker-style-label"><strong>Choose your note format</strong><span>Select how AI should organize the notes.</span></div>
          <div className="note-maker-style-grid">{styles.map((style) => <button key={style.value} className={`note-maker-style ${noteMakerStyle === style.value ? "selected" : ""}`} onClick={() => setNoteMakerStyle(style.value)}><span className="note-maker-style-check">{noteMakerStyle === style.value ? "✓" : ""}</span><strong>{style.label}</strong><small>{style.desc}</small></button>)}</div>
          <button className="note-maker-generate" disabled={noteMakerLoading || !noteMakerFiles.length} onClick={generateNoteMakerNotes}>{noteMakerLoading ? "✨ Reading files and making notes..." : "✨ Generate My Notes"}</button>
          {noteMakerError && <div className={`note-maker-message ${noteMakerError.includes("saved") || noteMakerError.includes("copied") ? "success" : "error"}`}>{noteMakerError}</div>}
        </div>
        {noteMakerResult && <div className="note-maker-result"><div className="note-maker-result-header"><div><h2>Your Study Notes</h2>{noteMakerProvider && <small>Generated using {noteMakerProvider}</small>}</div><div className="note-maker-actions"><button onClick={copyNoteMakerNotes}>Copy</button><button onClick={downloadNoteMakerNotes}>Download</button><button onClick={saveNoteMakerNotes}>Save to {activeSubjectData?.name || "Subject"}</button></div></div><div className="note-maker-content"><ReactMarkdown>{noteMakerResult}</ReactMarkdown></div></div>}
      </div>
    );
  }

  function renderReviewer() {
    return (
      <div className="page-content">
        <h1>AI Reviewer 📝</h1>
        <p>Generate and save reviewers based on your uploaded materials.</p>

        {!currentText && (
          <div className="section-card">
            <p>Upload materials under {activeSubjectData?.name} first.</p>
            <button className="primary-button" onClick={() => setPage("My Materials")}>
              Upload Materials
            </button>
          </div>
        )}

        {currentText && (
          <>
            {renderToolSourceSelector("reviewer", "Reviewer")}
          <button className="primary-button" onClick={generateReviewer} disabled={reviewerLoading}>
            {reviewerLoading ? "Generating..." : `Generate New Reviewer (${getToolSelectedFiles("reviewer").length} file${getToolSelectedFiles("reviewer").length === 1 ? "" : "s"})`}
          </button>
          </>
        )}

        {reviewerLoading && (
          <div className="section-card loading-message">
            <span className="loading-spinner" />
            Creating your reviewer...
          </div>
        )}

        {reviewer && !reviewerLoading && (
          <div className="section-card reviewer-content">
            <div className="section-header">
              <h2>Your Reviewer</h2>
              <span className="provider-label">AI: {reviewerProvider}</span>
            </div>

            <ReactMarkdown>{reviewer}</ReactMarkdown>

            <button className="primary-button" onClick={saveReviewer}>
              💾 Save Reviewer
            </button>
          </div>
        )}
      </div>
    );
  }

  // FLASHCARDS
  function renderFlashcards() {
    const card = flashcards[currentCard];

    return (
      <div className="page-content">
        <h1>Flashcards 🃏</h1>
        <p>Recall the answer before flipping. Track what you know.</p>

        {readyFiles.length === 0 && flashcards.length === 0 && (
          <div className="section-card">
            <p>Upload study materials first.</p>
            <button className="primary-button" onClick={() => setPage("My Materials")}>
              Upload Materials
            </button>
          </div>
        )}

        {readyFiles.length > 0 && (
          <div className="section-card flashcard-source-selector">
            <div className="section-header">
              <h2>📚 Choose Flashcard Sources</h2>
              <span>{flashcardSelectedFiles.length} of {readyFiles.length} selected</span>
            </div>
            <p>Select the files you want the AI to use. This selection only affects flashcards.</p>
            <div className="source-selection-actions">
              <button className="secondary-button" onClick={selectAllFlashcardSources}>Select All</button>
              <button className="secondary-button" onClick={clearFlashcardSources}>Clear Selection</button>
            </div>
            <div className="file-list flashcard-source-list">
              {readyFiles.map((file) => (
                <label className="file-item flashcard-source-item" key={file.id}>
                  <div className="file-item-info">
                    <span className="file-icon">📄</span>
                    <div>
                      <strong>{file.name}</strong>
                      <small>{file.text.length.toLocaleString()} characters{file.cloud ? " • ☁ Cloud Saved" : ""}</small>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={flashcardSelectedIds.includes(file.id)}
                    onChange={() => toggleFlashcardSource(file.id)}
                    aria-label={`Use ${file.name} for flashcards`}
                  />
                </label>
              ))}
            </div>
            {flashcards.length === 0 && (
              <button className="primary-button" onClick={generateFlashcards} disabled={flashcardLoading || flashcardSelectedFiles.length === 0}>
                {flashcardLoading ? "Generating..." : `Generate Flashcards (${flashcardSelectedFiles.length} file${flashcardSelectedFiles.length === 1 ? "" : "s"})`}
              </button>
            )}
          </div>
        )}

        {flashcardLoading && (
          <div className="loading-message">
            <span className="loading-spinner" />
            Creating flashcards...
          </div>
        )}

        {card && (
          <div className="flashcard-section">
            <div className="flashcard-top">
              <span>Card {currentCard + 1} of {flashcards.length}</span>
              <span className="provider-label">AI: {flashcardProvider}</span>
            </div>

            <button
              className={`flashcard ${flipped ? "flipped" : ""}`}
              onClick={flipCard}
            >
              <div className="flashcard-inner">
                <div className="flashcard-front">
                  <small>QUESTION</small>
                  <div className="flashcard-text">{cardQuestion(card)}</div>
                  <span className="flip-hint">Click to reveal answer</span>
                </div>

                <div className="flashcard-back">
                  <small>ANSWER</small>
                  <div className="flashcard-text">{cardAnswer(card)}</div>
                  <span className="flip-hint">Click to see question</span>
                </div>
              </div>
            </button>

            <div className="flashcard-controls">
              <button className="secondary-button" onClick={previousCard}>← Previous</button>
              <button className="secondary-button" onClick={shuffleCards}>🔀 Shuffle</button>
              <button className="secondary-button" onClick={nextCard}>Next →</button>
            </div>

            {flipped && (
              <div className="flashcard-mastery">
                <p>How well did you know this?</p>
                <button className="primary-button" onClick={() => markCard("known")}>
                  ✓ I Know It
                </button>
                <button className="secondary-button" onClick={() => markCard("learning")}>
                  ↻ Still Learning
                </button>
              </div>
            )}

            <div className="section-card">
              <h2>Flashcard Tools</h2>
              <div className="tool-grid">
                <button className="tool-card" onClick={reviewDifficultCards}>
                  <span>🔁</span>
                  <strong>Review Again</strong>
                  <small>Practice the remaining cards</small>
                </button>

                <button className="tool-card" onClick={saveFlashcards}>
                  <span>💾</span>
                  <strong>Save Deck</strong>
                  <small>Keep in this subject</small>
                </button>

                <button className="tool-card" onClick={generateFlashcards}>
                  <span>✨</span>
                  <strong>Regenerate</strong>
                  <small>Create a new deck</small>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // QUIZ
  function renderQuiz() {
    const currentQuestion = quiz[quizIndex];

    return (
      <div className="page-content">
        <h1>AI Quiz Mode 🎯</h1>
        <p>Test yourself and track your performance.</p>

        {!currentText && quiz.length === 0 && (
          <div className="section-card">
            <p>Upload materials to generate a quiz.</p>
            <button className="primary-button" onClick={() => setPage("My Materials")}>
              Upload Materials
            </button>
          </div>
        )}

        {currentText && quiz.length === 0 && !quizLoading && (
          <>
            {renderToolSourceSelector("quiz", "Quiz")}
          <div className="section-card quiz-settings">
            <h2>Quiz Settings</h2>

            <label className="setting-label">
              Question Type
              <select value={quizType} onChange={(event) => setQuizType(event.target.value)}>
                <option value="mixed">Mixed</option>
                <option value="multiple-choice">Multiple Choice</option>
                <option value="true-false">True or False</option>
                <option value="identification">Identification</option>
              </select>
            </label>

            <label className="setting-label">
              Difficulty
              <select value={quizDifficulty} onChange={(event) => setQuizDifficulty(event.target.value)}>
                <option value="mixed">Mixed</option>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </label>

            <label className="setting-label">
              Number of Questions
              <select value={quizCount} onChange={(event) => setQuizCount(event.target.value)}>
                <option value="5">5 Questions</option>
                <option value="10">10 Questions</option>
                <option value="15">15 Questions</option>
                <option value="20">20 Questions</option>
              </select>
            </label>

            <label className="setting-label">
              <span>Exam Mode</span>
              <input
                type="checkbox"
                checked={quizExamMode}
                onChange={(event) => setQuizExamMode(event.target.checked)}
              />
            </label>

            {quizExamMode && (
              <label className="setting-label">
                Timer (minutes)
                <select value={quizTimeLimit} onChange={(event) => setQuizTimeLimit(event.target.value)}>
                  <option value="5">5 Minutes</option>
                  <option value="10">10 Minutes</option>
                  <option value="15">15 Minutes</option>
                  <option value="20">20 Minutes</option>
                  <option value="30">30 Minutes</option>
                </select>
              </label>
            )}

            <button className="primary-button" onClick={generateQuiz} disabled={getToolSelectedFiles("quiz").length === 0}>
              Generate Quiz ({getToolSelectedFiles("quiz").length} file{getToolSelectedFiles("quiz").length === 1 ? "" : "s"})
            </button>
          </div>
          </>
        )}

        {quizLoading && (
          <div className="section-card loading-message">
            <span className="loading-spinner" />
            AI is preparing your questions...
          </div>
        )}

        {quiz.length > 0 && !quizFinished && currentQuestion && (
          <div className="section-card quiz-container">
            <div className="quiz-header">
              <span>Question {quizIndex + 1} / {quiz.length}</span>
              <span className="provider-label">AI: {quizProvider}</span>
            </div>

            {quizExamMode && (
              <div className="quiz-timer">
                ⏱ {Math.floor(quizTimer / 60)}:{String(quizTimer % 60).padStart(2, "0")}
              </div>
            )}

            <div className="quiz-progress-bar">
              <div className="quiz-progress-fill" style={{ width: `${((quizIndex + 1) / quiz.length) * 100}%` }} />
            </div>

            <div className="quiz-type-label">
              {getQuestionType(currentQuestion).replace(/-/g, " ")}
            </div>

            <h2 className="quiz-question">
              {currentQuestion.question || currentQuestion.prompt || currentQuestion.text}
            </h2>

            {getQuestionType(currentQuestion).includes("multiple") &&
              getQuestionOptions(currentQuestion).length > 0 && (
                <div className="quiz-options">
                  {getQuestionOptions(currentQuestion).map((option, index) => (
                    <button
                      key={index}
                      className={`quiz-option ${
                        quizAnswers[quizIndex] === option ? "selected" : ""
                      } ${
                        quizSubmitted && isCorrectAnswer(option, getCorrectAnswer(currentQuestion))
                          ? "correct"
                          : ""
                      } ${
                        quizSubmitted &&
                        quizAnswers[quizIndex] === option &&
                        !isCorrectAnswer(option, getCorrectAnswer(currentQuestion))
                          ? "incorrect"
                          : ""
                      }`}
                      onClick={() => setQuizAnswer(option)}
                      disabled={quizSubmitted}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              )}

            {getQuestionType(currentQuestion).includes("true") && (
              <div className="quiz-options">
                {["True", "False"].map((option) => (
                  <button
                    key={option}
                    className={`quiz-option ${
                      quizAnswers[quizIndex] === option ? "selected" : ""
                    } ${
                      quizSubmitted && isCorrectAnswer(option, getCorrectAnswer(currentQuestion))
                        ? "correct"
                        : ""
                    } ${
                      quizSubmitted &&
                      quizAnswers[quizIndex] === option &&
                      !isCorrectAnswer(option, getCorrectAnswer(currentQuestion))
                        ? "incorrect"
                        : ""
                    }`}
                    onClick={() => setQuizAnswer(option)}
                    disabled={quizSubmitted}
                  >
                    {option}
                  </button>
                ))}
              </div>
            )}

            {getQuestionType(currentQuestion).includes("identification") && (
              <input
                className="quiz-answer-input"
                placeholder="Type your answer..."
                value={quizAnswers[quizIndex] || ""}
                onChange={(event) => setQuizAnswer(event.target.value)}
                disabled={quizSubmitted}
              />
            )}

            {!quizSubmitted && currentQuestion.hint && (
              <div>
                <button className="secondary-button" onClick={() => setShowHint((previous) => !previous)}>
                  💡 {showHint ? "Hide Hint" : "Show Hint"}
                </button>
                {showHint && <div className="quiz-feedback">{currentQuestion.hint}</div>}
              </div>
            )}

            {quizSubmitted && (
              <div className={`quiz-feedback ${
                isCorrectAnswer(quizAnswers[quizIndex], getCorrectAnswer(currentQuestion))
                  ? "correct-feedback"
                  : "incorrect-feedback"
              }`}>
                <strong>
                  {isCorrectAnswer(quizAnswers[quizIndex], getCorrectAnswer(currentQuestion))
                    ? "Correct! 🎉"
                    : "Incorrect"}
                </strong>

                <p>
                  <strong>Correct Answer:</strong> {getCorrectAnswer(currentQuestion)}
                </p>

                {currentQuestion.explanation && (
                  <p><strong>Explanation:</strong> {currentQuestion.explanation}</p>
                )}
              </div>
            )}

            {!quizSubmitted ? (
              <button
                className="primary-button quiz-action"
                onClick={checkCurrentAnswer}
                disabled={quizAnswers[quizIndex] === undefined || quizAnswers[quizIndex] === ""}
              >
                Check Answer
              </button>
            ) : (
              <button className="primary-button quiz-action" onClick={nextQuizQuestion}>
                {quizIndex === quiz.length - 1 ? "Finish Quiz" : "Next Question →"}
              </button>
            )}
          </div>
        )}

        {quizFinished && (
          <div className="section-card quiz-result">
            <span className="quiz-result-icon">🏆</span>
            <h2>Quiz Completed!</h2>

            <div className="quiz-score-display">
              {calculateQuizScore()} / {quiz.length}
            </div>

            <div className="quiz-percentage">
              {Math.round((calculateQuizScore() / quiz.length) * 100)}%
            </div>

            <p>
              {calculateQuizScore() === quiz.length
                ? "Perfect score! Amazing work!"
                : calculateQuizScore() / quiz.length >= 0.7
                  ? "Great job! Keep practicing!"
                  : "Keep studying and try again!"}
            </p>

            <button className="primary-button" onClick={restartQuiz}>
              Try Again
            </button>

            <button className="secondary-button" onClick={saveQuiz}>
              💾 Save Quiz
            </button>

            <button
              className="secondary-button"
              onClick={() => {
                setQuiz([]);
                setQuizFinished(false);
              }}
            >
              Create Another Quiz
            </button>
          </div>
        )}
      </div>
    );
  }

  // AI CHAT
  function renderChat() {
    return (
      <div className="page-content">
        <h1>AI Study Tutor 💬</h1>
        <p>Ask questions and get explanations based on your uploaded materials.</p>

        {!currentText && (
          <div className="section-card">
            <p>Upload materials first.</p>
            <button className="primary-button" onClick={() => setPage("My Materials")}>
              Upload Materials
            </button>
          </div>
        )}

        {currentText && (
          <>
            {renderToolSourceSelector("tutor", "AI Tutor")}
          <div className="chat-container">
            <div className="chat-context">
              <span>📚</span>
              <div>
                <strong>{activeSubjectData?.name} materials connected</strong>
                <small>{getToolSelectedFiles("tutor").length} selected file(s)</small>
              </div>
            </div>

            <div className="chat-messages">
              {chatMessages.length === 0 && (
                <div className="chat-empty">
                  <span>🤖</span>
                  <h3>Hi! I'm your Study Tutor.</h3>
                  <p>Ask me to explain, summarize or give examples.</p>

                  <div className="chat-suggestions">
                    {[
                      "Summarize my materials",
                      "Explain the hardest topic",
                      "Give me an example",
                      "Quiz me on this subject",
                    ].map((suggestion) => (
                      <button
                        className="chat-suggestion"
                        key={suggestion}
                        onClick={() => setChatInput(suggestion)}
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {chatMessages.map((message, index) => (
                <div
                  key={index}
                  className={`chat-message ${
                    message.role === "user" ? "user-message" : "ai-message"
                  }`}
                >
                  <div className="chat-avatar">
                    {message.role === "user" ? "👤" : "🤖"}
                  </div>

                  <div className="chat-bubble">
                    <ReactMarkdown>{message.content}</ReactMarkdown>
                    {message.provider && (
                      <small className="chat-provider">AI: {message.provider}</small>
                    )}
                  </div>
                </div>
              ))}

              {chatLoading && (
                <div className="chat-message ai-message">
                  <div className="chat-avatar">🤖</div>
                  <div className="chat-bubble">
                    <span className="loading-spinner" />
                    Thinking...
                  </div>
                </div>
              )}

              <div ref={chatEndRef} />
            </div>

            <div className="chat-input-area">
              <textarea
                value={chatInput}
                onChange={(event) => setChatInput(event.target.value)}
                placeholder="Ask your tutor..."
                rows={2}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    sendChat();
                  }
                }}
              />

              <button
                className="primary-button chat-send"
                onClick={sendChat}
                disabled={chatLoading || !chatInput.trim()}
              >
                Send
              </button>
            </div>

            <button className="secondary-button chat-clear" onClick={() => setChatMessages([])}>
              Clear Chat
            </button>
          </div>
          </>
        )}
      </div>
    );
  }

  // PLANNER
  function renderPlanner() {
    const sortedTasks = [...plannerTasks].sort((a, b) => a.date.localeCompare(b.date));

    return (
      <div className="page-content">
        <h1>Study Planner 📅</h1>
        <p>Manage your study goals, tasks and deadlines.</p>

        <div className="section-card planner-add">
          <h2>Add a Study Task</h2>

          <input
            className="planner-input"
            placeholder="What do you need to study?"
            value={taskInput}
            onChange={(event) => setTaskInput(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && addTask()}
          />

          <label className="setting-label">
            Date
            <input type="date" value={taskDate} onChange={(event) => setTaskDate(event.target.value)} />
          </label>

          <button className="primary-button" onClick={addTask} disabled={!taskInput.trim()}>
            + Add Task
          </button>
        </div>

        <div className="planner-summary">
          <div className="dashboard-card">
            <h3>Total</h3>
            <div className="dashboard-number">{plannerTasks.length}</div>
          </div>

          <div className="dashboard-card">
            <h3>Completed</h3>
            <div className="dashboard-number">{completedTasks}</div>
          </div>

          <div className="dashboard-card">
            <h3>Remaining</h3>
            <div className="dashboard-number">{plannerTasks.length - completedTasks}</div>
          </div>
        </div>

        <div className="section-card">
          <h2>Your Tasks</h2>

          {sortedTasks.length === 0 && (
            <div className="empty-state">
              <span>📅</span>
              <p>No tasks yet.</p>
            </div>
          )}

          {sortedTasks.map((task) => (
            <div
              key={task.id}
              className={`planner-task ${task.completed ? "completed-task" : ""}`}
            >
              <input type="checkbox" checked={task.completed} onChange={() => toggleTask(task.id)} />

              <div className="planner-task-info">
                <strong>{task.title}</strong>
                <small>
                  {task.date}
                  {task.subjectId
                    ? ` • ${subjects.find((s) => s.id === task.subjectId)?.name || ""}`
                    : ""}
                </small>
              </div>

              <button className="delete-button" onClick={() => deleteTask(task.id)}>✕</button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // PROGRESS
  function renderProgress() {
    const history = progress.quizHistory;

    const average = history.length
      ? Math.round(history.reduce((sum, item) => sum + item.percentage, 0) / history.length)
      : 0;

    const highest = history.length
      ? Math.max(...history.map((item) => item.percentage))
      : 0;

    const currentSubjectHistory = history.filter(
      (item) => item.subjectId === activeSubject,
    );

    const subjectAverage = currentSubjectHistory.length
      ? Math.round(
          currentSubjectHistory.reduce((sum, item) => sum + item.percentage, 0) /
            currentSubjectHistory.length,
        )
      : 0;

    const recentHistory = history.slice(0, 7);

    return (
      <div className="page-content">
        <h1>Study Progress 📈</h1>
        <p>Review your achievements and track your improvement.</p>

        <div className="dashboard-cards">
          <div className="dashboard-card">
            <span className="dashboard-card-icon">⚡</span>
            <h3>Total XP</h3>
            <div className="dashboard-number">{xp}</div>
            <p>Level {level}</p>
          </div>

          <div className="dashboard-card">
            <span className="dashboard-card-icon">🔥</span>
            <h3>Streak</h3>
            <div className="dashboard-number">{streak}</div>
            <p>Days</p>
          </div>

          <div className="dashboard-card">
            <span className="dashboard-card-icon">🎯</span>
            <h3>Quizzes</h3>
            <div className="dashboard-number">{history.length}</div>
            <p>Completed</p>
          </div>

          <div className="dashboard-card">
            <span className="dashboard-card-icon">📊</span>
            <h3>Average</h3>
            <div className="dashboard-number">{average}%</div>
            <p>All quizzes</p>
          </div>
        </div>

        <div className="planner-summary">
          <div className="dashboard-card">
            <h3>Highest Score</h3>
            <div className="dashboard-number">{highest}%</div>
          </div>

          <div className="dashboard-card">
            <h3>Subject Average</h3>
            <div className="dashboard-number">{subjectAverage}%</div>
          </div>

          <div className="dashboard-card">
            <h3>Tasks Completed</h3>
            <div className="dashboard-number">{completedTasks}</div>
          </div>
        </div>

        <div className="section-card">
          <h2>Level Progress</h2>
          <h3>Level {level}</h3>
          <div className="xp-progress">
            <div className="xp-progress-fill" style={{ width: `${levelXP}%` }} />
          </div>
          <p>{levelXP}/100 XP until the next level</p>
        </div>

        <div className="section-card">
          <h2>Weekly Activity</h2>

          <div className="weekly-grid">
            {Array.from({ length: 7 }, (_, index) => {
              const date = new Date();
              date.setDate(date.getDate() - (6 - index));
              const dateString = date.toLocaleDateString("en-CA");
              const studied = studyDays.includes(dateString);

              return (
                <div className="weekly-day" key={dateString}>
                  <span>{date.toLocaleDateString(undefined, { weekday: "short" })}</span>
                  <div className={`weekly-dot ${studied ? "studied" : ""}`}>
                    {studied ? "✓" : ""}
                  </div>
                  <small>{date.getDate()}</small>
                </div>
              );
            })}
          </div>
        </div>

        <div className="section-card">
          <h2>Quiz History</h2>

          {history.length === 0 && (
            <div className="empty-state">
              <span>🎯</span>
              <p>Take your first quiz to see your scores.</p>
            </div>
          )}

          {recentHistory.map((item) => (
            <div className="history-item" key={item.id}>
              <div className="history-info">
                <strong>{item.subjectName || "Quiz"}: {item.score}/{item.total}</strong>
                <small>{item.date} • {item.difficulty || "Mixed"}</small>
              </div>
              <div className="history-score">{item.percentage}%</div>
            </div>
          ))}
        </div>

        <div className="section-card">
          <h2>Recent Activity</h2>

          {progress.activities.length === 0 && (
            <div className="empty-state">
              <span>📌</span>
              <p>Your activities will appear here.</p>
            </div>
          )}

          {progress.activities.slice(0, 30).map((activity) => (
            <div className="activity-item" key={activity.id}>
              <span>📌</span>
              <div>
                <strong>{activity.message}</strong>
                <small>{activity.date}</small>
              </div>
            </div>
          ))}
        </div>

        <button className="secondary-button" onClick={resetProgress}>
          Reset Progress
        </button>
      </div>
    );
  }

  function renderProfileAvatar() {
    if (profileAvatar.startsWith("data:image")) return <img src={profileAvatar} alt="Profile" className="studyhub-avatar-image" />;
    if (profileAvatar) return <span>{profileAvatar}</span>;
    return <span>{(displayName || accountEmail || "S").charAt(0).toUpperCase()}</span>;
  }

  function handleAvatarUpload(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) { setAvatarUploadMessage("Please choose an image file."); return; }
    if (file.size > 1024 * 1024) { setAvatarUploadMessage("Please choose an image smaller than 1 MB."); return; }
    const reader = new FileReader();
    reader.onload = () => { setProfileAvatar(String(reader.result || "")); setAvatarUploadMessage("Photo selected. Click Save Profile to apply it."); };
    reader.onerror = () => setAvatarUploadMessage("Unable to read that image.");
    reader.readAsDataURL(file);
    event.target.value = "";
  }

  function renderProfile() {
    return (
      <div className="page-content">
        <div className="welcome-section"><h1>My Profile 👤</h1><p>Personalize your StudyHub account.</p></div>
        <div className="section-card studyhub-profile-card">
          <div className="studyhub-profile-avatar">{renderProfileAvatar()}</div>
          <h2 className="studyhub-profile-heading">Profile picture</h2>
          <p className="studyhub-profile-help">Choose one of our avatars or upload your own image.</p>
          <div className="studyhub-avatar-gallery">
            {builtInAvatars.map((avatar, index) => (
              <button type="button" key={`${avatar}-${index}`} className={`studyhub-avatar-choice ${profileAvatar === avatar ? "selected" : ""}`} onClick={() => { setProfileAvatar(avatar); setAvatarUploadMessage("Avatar selected. Click Save Profile to apply it."); }} aria-label={`Choose avatar ${avatar}`} title={`Choose ${avatar}`}>
                {avatar}{profileAvatar === avatar && <span className="studyhub-avatar-check">✓</span>}
              </button>
            ))}
          </div>
          <label className="studyhub-upload-avatar">📷 Upload your own picture<input type="file" accept="image/*" onChange={handleAvatarUpload} /></label>
          {avatarUploadMessage && <p className="studyhub-profile-message">{avatarUploadMessage}</p>}
          <label htmlFor="studyhub-profile-name">Display name</label>
          <input id="studyhub-profile-name" className="studyhub-profile-input" type="text" maxLength={40} value={profileNameInput} onChange={(e) => setProfileNameInput(e.target.value)} placeholder="Enter your display name" />
          <label>Email address</label><div className="studyhub-profile-email">{accountEmail || "Not available"}</div>
          <button className="primary-button" onClick={saveProfileName} disabled={profileSaving}>{profileSaving ? "Saving..." : "Save Profile"}</button>
          {profileMessage && <p className="studyhub-profile-message">{profileMessage}</p>}
        </div>
      </div>
    );
  }

  function renderCurrentPage() {
    switch (page) {
      case "Home":
        return renderHome();
      case "My Materials":
        return renderMaterials();
      case "AI Note Maker":
        return renderNoteMaker();
      case "Reviewer":
        return renderReviewer();
      case "Flashcards":
        return renderFlashcards();
      case "Quizzes":
        return renderQuiz();
      case "AI Tutor":
        return renderChat();
      case "Study Planner":
        return renderPlanner();
      case "Study Progress":
        return renderProgress();
      case "Profile":
        return renderProfile();
      case "Feedback":
        return renderFeedback();
      default:
        return renderHome();
    }
  }

  return (
    <div className={`app ${darkMode ? "dark-mode" : ""}`}>
      <aside className="sidebar">
        <div className="sidebar-brand">
          <span className="brand-icon">📚</span>
          <div>
            <h2>StudyHub</h2>
            <small>Your AI Study Companion</small>
          </div>
        </div>

        <div className="sidebar-nav">
          <small className="nav-heading">MENU</small>

          {navigation.map((item) => (
            <button
              key={item.name}
              className={`nav-item ${page === item.name ? "active" : ""}`}
              onClick={() => setPage(item.name)}
            >
              <span className="nav-icon">{item.icon}</span>
              <span>{item.name}</span>
            </button>
          ))}
        </div>

        <div className="sidebar-bottom">
          <button className="studyhub-sidebar-user" onClick={() => setPage("Profile")} title="Open profile">
            <span className="studyhub-sidebar-avatar">{renderProfileAvatar()}</span>
            <span className="studyhub-sidebar-user-text"><strong>{displayName || "My Profile"}</strong><small>Account settings</small></span>
          </button>
          <div className="backend-status">
            <span className={`status-dot ${health === "online" ? "online" : "offline"}`} />
            <span>
              Backend {health === "online" ? "Online" : health === "checking" ? "Checking..." : "Offline"}
            </span>
          </div>
          {health === "online" && aiProviderStatus && (
            <div className="ai-provider-monitor" title="Provider configuration and circuit-breaker status">
              <small className="ai-provider-monitor-title">AI PROVIDERS</small>
              {Object.entries(aiProviderStatus).map(([name, status]) => {
                const configured = status?.configured;
                const cooling = status?.status === "cooldown";
                const online = configured && !cooling && (name !== "ollama" || status.localStatus === "online");
                const label = !configured ? "Not configured" : cooling ? "Cooling down" : name === "ollama" && status.localStatus !== "online" ? "Local offline" : "Ready";
                return (
                  <div className="ai-provider-monitor-row" key={name}>
                    <span className={`ai-provider-mini-dot ${online ? "ready" : cooling ? "cooldown" : "unavailable"}`} />
                    <span>{name.charAt(0).toUpperCase() + name.slice(1)}</span>
                    <small>{label}</small>
                  </div>
                );
              })}
            </div>
          )}

          <button className="theme-toggle" onClick={() => setDarkMode((previous) => !previous)}>
            {darkMode ? "☀️ Light Mode" : "🌙 Dark Mode"}
          </button>

          {onLogout && (
            <button className="sidebar-logout" onClick={onLogout}>
              🚪 Log Out
            </button>
          )}
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div>
            <span className="topbar-page">{page}</span>
            <small className="topbar-subject">
              📘 {activeSubjectData?.name || "General"}
            </small>
          </div>

          <div className="topbar-actions">
            <span className="topbar-status">
              <span className={`status-dot ${health === "online" ? "online" : "offline"}`} />
              {health === "online" ? "AI Connected" : "AI Offline"}
            </span>

            <span className="topbar-xp">⚡ {xp} XP</span>


          </div>
        </header>

        {renderCurrentPage()}
      </main>
    </div>
  );
}

export default App;