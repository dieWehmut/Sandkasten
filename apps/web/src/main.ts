import { createApp } from 'vue';
import App from './App.vue';
import './styles/tokens.css';
import './styles/schemes.css';
import './styles/base.css';
import './styles/workbench.css';
import './styles/runtimeMode.css';
import './styles/editor.css';
import './styles/output.css';
import './styles/sheets.css';
import './styles/ide.css';
import './styles/welcome.css';
import './styles/menu.css';
import './styles/dropdown.css';
import './styles/notifications.css';
import './styles/apiEndpoint.css';
import './styles/discardDialog.css';
import '@xterm/xterm/css/xterm.css';
import { installRendererErrorSink } from './rendererErrors';
import './styles/terminal.css';

installRendererErrorSink(window);

createApp(App).mount('#app');
