import type { CandidateProfile, ProfileFacts } from "../../src/types.js";

export const facts: ProfileFacts = {
  full_name: "Aysel Məmmədova",
  first_name: "Aysel",
  last_name: "Məmmədova",
  email: "aysel@example.com",
  linkedin: "https://linkedin.com/in/aysel",
  github: "https://github.com/aysel",
  years_experience: 6,
  current_title: "Backend Engineer",
};

export const profile: CandidateProfile = {
  fullName: "Aysel Məmmədova",
  headline: "Backend Engineer",
  titles: ["Backend Engineer"],
  targetRoles: ["Backend Engineer"],
  seniority: "senior",
  yearsExperience: 6,
  skills: ["python", "postgresql", "docker", "aws"],
  primarySkills: ["python", "postgresql"],
  languages: [{ language: "English", level: "C1" }],
  location: "Baku",
  citizenship: ["AZ"],
  workAuthorization: [],
  needsVisaSponsorship: true,
  openToRelocation: true,
  openToRemote: true,
  education: [],
  summary: "Backend engineer.",
};

export const goodLetter = {
  subject: "Backend Engineer application",
  body: "Hello Acme team,\n\nI saw the Backend Engineer opening. I have 6 years of experience building services with Python and PostgreSQL, and I would enjoy applying that at Acme. My CV is attached.",
};
