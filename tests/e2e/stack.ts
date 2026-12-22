const isolated = process.env.DOCINTEL_PHASE9 === "1";
export const register = isolated
  ? "http://localhost:4109/register"
  : "http://localhost:4000/register";
export const api = isolated
  ? "http://localhost:8109/api/v1/"
  : "http://localhost:8025/api/v1/";
