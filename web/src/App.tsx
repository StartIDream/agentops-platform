import { Navigate, Route, Routes } from 'react-router-dom';
import LoginPage from './pages/LoginPage';
import ChatPage from './pages/ChatPage';
import AgentsPage from './pages/AgentsPage';
import DashboardPage from './pages/DashboardPage';
import ToolsPage from './pages/ToolsPage';
import ReviewPage from './pages/ReviewPage';
import McpPage from './pages/McpPage';
import KnowledgePage from './pages/KnowledgePage';
import TracePage from './pages/TracePage';
import EvalPage from './pages/EvalPage';
import GuardrailPage from './pages/GuardrailPage';
import PromptLabPage from './pages/PromptLabPage';
import { getToken } from './api';

function RequireAuth({ children }: { children: React.ReactNode }) {
  return getToken() ? <>{children}</> : <Navigate to="/login" replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/" element={<RequireAuth><ChatPage /></RequireAuth>} />
      <Route path="/agents" element={<RequireAuth><AgentsPage /></RequireAuth>} />
      <Route path="/tools" element={<RequireAuth><ToolsPage /></RequireAuth>} />
      <Route path="/mcp" element={<RequireAuth><McpPage /></RequireAuth>} />
      <Route path="/review" element={<RequireAuth><ReviewPage /></RequireAuth>} />
      <Route path="/knowledge" element={<RequireAuth><KnowledgePage /></RequireAuth>} />
      <Route path="/dashboard" element={<RequireAuth><DashboardPage /></RequireAuth>} />
      <Route path="/traces" element={<RequireAuth><TracePage /></RequireAuth>} />
      <Route path="/eval" element={<RequireAuth><EvalPage /></RequireAuth>} />
      <Route path="/prompt-lab" element={<RequireAuth><PromptLabPage /></RequireAuth>} />
      <Route path="/guardrail" element={<RequireAuth><GuardrailPage /></RequireAuth>} />
    </Routes>
  );
}
