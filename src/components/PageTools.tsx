import { useNavigate } from 'react-router';
import { IconButton } from './IconButton';

export function PageTools() {
  const navigate = useNavigate();
  return <div role="group" aria-label="常用工具">
    <IconButton icon="search" aria-label="查单词" onClick={() => void navigate('/search')} />
    <IconButton icon="gear" aria-label="设置" onClick={() => void navigate('/settings')} />
  </div>;
}
