import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import 'tdesign-react/es/style/index.css';
import App from './App';
import './styles.css';

const demoMode = import.meta.env.VITE_DEMO_MODE === '1';

async function bootstrap() {
  // 演示模式：装载 fetch 拦截层，用内置数据集替代真实后端
  if (demoMode) {
    const { installDemoFetch } = await import('./demo/mockFetch');
    installDemoFetch();
  }

  // 从 Vite 的 base 推导路由前缀，保证 GitHub Pages 子路径下跳转正确
  const basename = import.meta.env.BASE_URL.replace(/\/$/, '') || '/';

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <BrowserRouter basename={basename}>
        <App />
      </BrowserRouter>
    </React.StrictMode>,
  );
}

void bootstrap();
