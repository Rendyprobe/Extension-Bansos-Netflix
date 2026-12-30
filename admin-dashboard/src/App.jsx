import { useState, useEffect, useCallback } from 'react';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import ExtensionInstall from './components/ExtensionInstall';
import HpApp from './pages/HpApp';
import api from './services/api';
import './App.css';

function App() {
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState(null);

  const handleLogout = useCallback(() => {
    localStorage.removeItem('auth_token');
    localStorage.removeItem('user_data');
    setUser(null);
    setIsLoggedIn(false);
  }, []);

  useEffect(() => {
    const token = localStorage.getItem('auth_token');
    const rawUserData = localStorage.getItem('user_data');

    if (!token || !rawUserData) {
      setLoading(false);
      return;
    }

    try {
      const parsed = JSON.parse(rawUserData);
      if (!parsed || parsed.role !== 'admin') {
        handleLogout();
        setLoading(false);
        return;
      }
    } catch {
      handleLogout();
      setLoading(false);
      return;
    }

    api
      .getMe()
      .then((freshUser) => {
        if (!freshUser || freshUser.role !== 'admin') {
          handleLogout();
          return;
        }
        localStorage.setItem('user_data', JSON.stringify(freshUser));
        setUser(freshUser);
        setIsLoggedIn(true);
      })
      .catch(() => {
        handleLogout();
      })
      .finally(() => {
        setLoading(false);
      });
  }, [handleLogout]);

  useEffect(() => {
    const onUnauthorized = () => handleLogout();
    window.addEventListener('admin-unauthorized', onUnauthorized);
    return () => window.removeEventListener('admin-unauthorized', onUnauthorized);
  }, [handleLogout]);

  const handleLogin = (token, userData) => {
    localStorage.setItem('auth_token', token);
    localStorage.setItem('user_data', JSON.stringify(userData));
    setUser(userData);
    setIsLoggedIn(true);
  };

  const hostname = window.location.hostname;
  const path = window.location.pathname.replace(/\/+$/, '') || '/';

  if ((hostname === 'bansosnetflix.my.id' || hostname === 'www.bansosnetflix.my.id') && path === '/') {
    window.location.replace('/hp');
    return null;
  }

  if (path === '/hp') {
    return <HpApp />;
  }

  if (path === '/install') {
    return (
      <div className="app public-install-page">
        <header className="public-header">
          <a href="/">Bansos Netflix</a>
          <span>Extension Installer</span>
        </header>
        <ExtensionInstall />
      </div>
    );
  }

  if (loading) {
    return <div className="loading-screen">Loading...</div>;
  }

  return (
    <div className="app">
      {isLoggedIn ? (
        <Dashboard user={user} onLogout={handleLogout} />
      ) : (
        <Login onLogin={handleLogin} />
      )}
    </div>
  );
}

export default App;
