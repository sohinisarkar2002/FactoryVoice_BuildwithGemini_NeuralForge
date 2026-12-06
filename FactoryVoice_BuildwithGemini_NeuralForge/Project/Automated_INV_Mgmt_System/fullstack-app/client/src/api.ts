import axios from 'axios';

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || 'http://localhost:4000',
  timeout: 10000,
});

// Global 401 interceptor: when the JWT expires or is invalid, clear the
// session and redirect to login instead of silently emptying every dashboard.
api.interceptors.response.use(
  response => response,
  error => {
    if (axios.isAxiosError(error) && error.response?.status === 401) {
      const currentPath = window.location.pathname;
      // Don't redirect if we're already on the login page (avoids a redirect loop)
      if (currentPath !== '/login') {
        sessionStorage.removeItem('token');
        sessionStorage.removeItem('user');
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

export default api;
