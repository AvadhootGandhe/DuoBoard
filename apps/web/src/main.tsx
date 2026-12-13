import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useParams } from "react-router-dom";
import { BackendGate } from "./components/BackendGate";
import { AuthProvider } from "./auth/AuthContext";
import AuthPage from "./auth/AuthPage";
import BoardPage from "./pages/BoardPage";
import LandingPage from "./pages/LandingPage";
import "./styles.css";

function KeyedBoardPage() {
  const { roomId = "" } = useParams();
  return <BoardPage key={roomId} />;
}

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/auth" element={<AuthPage />} />
          <Route path="/b/:roomId" element={<KeyedBoardPage />} />
          <Route path="/board/:roomId" element={<KeyedBoardPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}

const container = document.getElementById("root");
if (!container) throw new Error("Missing root element");

const appWindow = window as Window & { __duoboardRoot?: Root };
appWindow.__duoboardRoot ??= createRoot(container);
appWindow.__duoboardRoot.render(
  <StrictMode>
    <BackendGate>
      <App />
    </BackendGate>
  </StrictMode>
);
