// Broad keyword vocabulary used for skills overlap and "missing keywords" demand analysis.
// The CV-derived profile skills are merged in at runtime, so non-tech roles work too.
export const SKILL_VOCAB: string[] = [
  // languages
  "javascript", "typescript", "python", "java", "kotlin", "swift", "objective-c", "go", "golang", "rust", "c", "c++", "c#", "php", "ruby", "scala", "elixir", "erlang", "clojure", "haskell", "dart", "r", "matlab", "perl", "lua", "bash", "sql", "solidity",
  // frontend
  "react", "react native", "next.js", "vue", "nuxt", "angular", "svelte", "redux", "html", "css", "sass", "tailwind", "webpack", "vite", "graphql", "apollo", "storybook", "jest", "cypress", "playwright", "web performance", "accessibility", "flutter", "ios", "android", "jetpack compose", "swiftui",
  // backend
  "node.js", "express", "nestjs", "django", "flask", "fastapi", "spring", "spring boot", ".net", "asp.net", "rails", "laravel", "symfony", "phoenix", "grpc", "rest", "microservices", "event-driven", "kafka", "rabbitmq", "redis", "elasticsearch", "postgresql", "postgres", "mysql", "mongodb", "dynamodb", "cassandra", "sqlite", "clickhouse", "snowflake", "bigquery", "oracle", "sql server",
  // infra
  "aws", "gcp", "azure", "docker", "kubernetes", "terraform", "ansible", "helm", "ci/cd", "github actions", "gitlab ci", "jenkins", "linux", "nginx", "prometheus", "grafana", "datadog", "observability", "sre", "devops", "serverless", "lambda", "cloudflare",
  // data / ml
  "machine learning", "deep learning", "pytorch", "tensorflow", "scikit-learn", "pandas", "numpy", "spark", "airflow", "dbt", "etl", "data engineering", "data analysis", "statistics", "nlp", "computer vision", "llm", "rag", "langchain", "mlops", "tableau", "power bi", "looker", "excel",
  // security / quality
  "security", "oauth", "penetration testing", "qa", "test automation", "selenium", "unit testing", "tdd",
  // product / design / other
  "product management", "agile", "scrum", "kanban", "jira", "figma", "ui design", "ux design", "user research", "design systems", "seo", "content marketing", "growth", "a/b testing", "analytics", "crm", "salesforce", "hubspot", "customer success", "technical writing", "project management", "stakeholder management", "leadership", "mentoring", "system design", "architecture", "distributed systems", "blockchain", "web3", "game development", "unity", "unreal", "phaser", "three.js", "webgl",
];

export function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Word-boundary aware containment for skills like "c++", "node.js", "go". */
export function containsSkill(textLower: string, skill: string): boolean {
  const s = skill.toLowerCase().trim();
  if (!s) return false;
  if (s === "go") return /\bgo(lang)?\b(?![- ]to\b)/.test(textLower) && /\bgolang\b|\bgo (developer|engineer)|\bin go\b|\bgo,|, go\b|\bgo\/|\(go\)/.test(textLower);
  if (s === "r") return /(^|[\s,(/])r([\s,)/]|$)(?!&)/.test(textLower) && /\br (programming|language|studio)\b|, r,|\(r\)|\br\/python|python\/r\b/.test(textLower);
  if (s === "c") return /\bc\/c\+\+|\bc, c\+\+|\bin c\b|\bc programming|\(c\)/.test(textLower);
  const re = new RegExp(`(^|[^a-z0-9+#.])${escapeRe(s)}($|[^a-z0-9+#])`, "i");
  return re.test(textLower);
}
