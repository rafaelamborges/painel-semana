import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'

export default function RequireAuth({ children }) {
  const { user, loading } = useAuth()
  const location = useLocation()

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-brand-50">
        <div className="w-12 h-12 border-4 border-brand-500 border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  // Preserva a rota original (ex: /join/CODE) pra o Login mandar o usuário de
  // volta pra lá depois de autenticar. Sem isso, convidado via link perde o
  // código quando o RequireAuth redireciona pra /login.
  if (!user) return <Navigate to="/login" state={{ from: location }} replace />

  return children
}
