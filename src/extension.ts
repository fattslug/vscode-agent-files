import * as vscode from 'vscode';
import * as path from 'path';

// ─── Tree Item ────────────────────────────────────────────────────────────────

type ItemKind = 'rootFolder' | 'subFolder' | 'file';

class AiConfigItem extends vscode.TreeItem {
  readonly kind: ItemKind;

  constructor(
    public readonly resourceUri: vscode.Uri,
    public readonly folderName: string,
    kind: ItemKind,
    collapsibleState: vscode.TreeItemCollapsibleState
  ) {
    super(resourceUri, collapsibleState);
    this.kind = kind;

    this.label = path.basename(resourceUri.fsPath);
    this.iconPath = kind === 'file' ? vscode.ThemeIcon.File : vscode.ThemeIcon.Folder;
    this.tooltip = new vscode.MarkdownString(
      `**${this.label}**\n\n\`${resourceUri.fsPath}\``
    );
    this.contextValue = kind === 'file' ? 'file' : 'folder';

    if (kind === 'file') {
      this.command = {
        command: 'vscode.open',
        title: 'Open File',
        arguments: [resourceUri],
      };
    }

    if (kind === 'rootFolder') {
      this.description = folderName === '.cursor' ? 'Cursor AI' : 'Claude AI';
    }
  }
}

// ─── Tree Data Provider ───────────────────────────────────────────────────────

class AiConfigProvider implements vscode.TreeDataProvider<AiConfigItem> {
  private readonly _onDidChangeTreeData =
    new vscode.EventEmitter<AiConfigItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private get targetFolders(): string[] {
    return vscode.workspace
      .getConfiguration('aiConfigExplorer')
      .get<string[]>('targetFolders', ['.cursor', '.claude']);
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: AiConfigItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: AiConfigItem): Promise<AiConfigItem[]> {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders?.length) return [];

    if (!element) {
      const rootItems: AiConfigItem[] = [];
      for (const wsFolder of workspaceFolders) {
        for (const target of this.targetFolders) {
          const uri = vscode.Uri.joinPath(wsFolder.uri, target);
          if (await this.uriExists(uri)) {
            rootItems.push(
              new AiConfigItem(
                uri,
                target,
                'rootFolder',
                vscode.TreeItemCollapsibleState.Expanded
              )
            );
          }
        }
      }
      return rootItems;
    }

    return this.readDirectory(element.resourceUri, element.folderName);
  }

  private async readDirectory(
    dirUri: vscode.Uri,
    folderName: string
  ): Promise<AiConfigItem[]> {
    const entries = await vscode.workspace.fs.readDirectory(dirUri);

    const sorted = entries.sort(([nameA, typeA], [nameB, typeB]) => {
      const aIsDir = typeA === vscode.FileType.Directory;
      const bIsDir = typeB === vscode.FileType.Directory;
      if (aIsDir !== bIsDir) return aIsDir ? -1 : 1;
      return nameA.localeCompare(nameB);
    });

    return sorted.map(([name, type]) => {
      const uri = vscode.Uri.joinPath(dirUri, name);
      const isDir = type === vscode.FileType.Directory;
      return new AiConfigItem(
        uri,
        folderName,
        isDir ? 'subFolder' : 'file',
        isDir
          ? vscode.TreeItemCollapsibleState.Collapsed
          : vscode.TreeItemCollapsibleState.None
      );
    });
  }

  private async uriExists(uri: vscode.Uri): Promise<boolean> {
    try {
      await vscode.workspace.fs.stat(uri);
      return true;
    } catch {
      return false;
    }
  }
}

// ─── files.exclude management ─────────────────────────────────────────────────

const MANAGED_KEY = 'aiConfigExplorer.managedExcludes';

function getTargetFolders(): string[] {
  return vscode.workspace
    .getConfiguration('aiConfigExplorer')
    .get<string[]>('targetFolders', ['.cursor', '.claude']);
}

function shouldHide(): boolean {
  return vscode.workspace
    .getConfiguration('aiConfigExplorer')
    .get<boolean>('hideFromNativeExplorer', true);
}

async function syncFilesExclude(context: vscode.ExtensionContext): Promise<void> {
  const hide = shouldHide();
  const targets = getTargetFolders();
  const config = vscode.workspace.getConfiguration('files');
  const currentExclude: Record<string, boolean> = { ...config.get('exclude') };

  const previouslyManaged: string[] =
    context.workspaceState.get<string[]>(MANAGED_KEY) ?? [];

  if (hide) {
    let changed = false;
    for (const folder of targets) {
      if (currentExclude[folder] !== true) {
        currentExclude[folder] = true;
        changed = true;
      }
    }
    if (changed) {
      await config.update('exclude', currentExclude, vscode.ConfigurationTarget.Workspace);
    }
    await context.workspaceState.update(MANAGED_KEY, targets);
  } else {
    let changed = false;
    for (const folder of previouslyManaged) {
      if (currentExclude[folder] === true) {
        delete currentExclude[folder];
        changed = true;
      }
    }
    if (changed) {
      await config.update('exclude', currentExclude, vscode.ConfigurationTarget.Workspace);
    }
    await context.workspaceState.update(MANAGED_KEY, []);
  }
}

// ─── Activation ───────────────────────────────────────────────────────────────

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('AI Config Explorer');
  log.appendLine('Extension activating…');

  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (workspaceFolders) {
    for (const ws of workspaceFolders) {
      log.appendLine(`  Workspace root: ${ws.uri.fsPath}`);
    }
  } else {
    log.appendLine('  ⚠ No workspace folders open');
  }

  const provider = new AiConfigProvider();

  const explorerView = vscode.window.createTreeView('aiConfigExplorer', {
    treeDataProvider: provider,
    showCollapseAll: true,
    canSelectMany: false,
  });
  const fullView = vscode.window.createTreeView('aiConfigExplorerFull', {
    treeDataProvider: provider,
    showCollapseAll: true,
    canSelectMany: false,
  });

  // Hide agent folders from the native file explorer
  syncFilesExclude(context);

  // Commands
  const refreshCmd = vscode.commands.registerCommand(
    'aiConfigExplorer.refresh',
    () => provider.refresh()
  );

  const openFileCmd = vscode.commands.registerCommand(
    'aiConfigExplorer.openFile',
    (item: AiConfigItem) => {
      if (item.kind === 'file') {
        vscode.commands.executeCommand('vscode.open', item.resourceUri);
      }
    }
  );

  const revealCmd = vscode.commands.registerCommand(
    'aiConfigExplorer.revealInExplorer',
    (item: AiConfigItem) => {
      vscode.commands.executeCommand('revealInExplorer', item.resourceUri);
    }
  );

  const toggleHideCmd = vscode.commands.registerCommand(
    'aiConfigExplorer.toggleHideFromExplorer',
    async () => {
      const current = shouldHide();
      await vscode.workspace
        .getConfiguration('aiConfigExplorer')
        .update('hideFromNativeExplorer', !current, vscode.ConfigurationTarget.Workspace);
    }
  );

  // File system watcher
  const watcher = vscode.workspace.createFileSystemWatcher(
    '**/{.cursor,.claude}/**'
  );
  watcher.onDidChange(() => provider.refresh());
  watcher.onDidCreate(() => provider.refresh());
  watcher.onDidDelete(() => provider.refresh());

  // Re-sync when our config or files.exclude changes
  const configWatcher = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('aiConfigExplorer')) {
      provider.refresh();
      syncFilesExclude(context);
    }
  });

  context.subscriptions.push(
    log,
    explorerView,
    fullView,
    refreshCmd,
    openFileCmd,
    revealCmd,
    toggleHideCmd,
    watcher,
    configWatcher
  );

  log.appendLine('Extension activated successfully.');
}

export function deactivate(): void {
  // cleanup handled via context.subscriptions
}
