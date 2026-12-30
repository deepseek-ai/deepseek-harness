# Import DeepSeek chats

English | [中文](deepseek-chat-import.zh.md)

You can import your chat history from the DeepSeek website (chat.deepseek.com) into DeepSeek Harness (DSH) and continue the conversations in the Web UI or the desktop app. Each conversation becomes a session in the workspace you choose and keeps its title and time. This guide assumes you started DSH through the [root README](../../../README.md#run).

There are two ways to import, and both produce the same sessions:

| Way | What you do | Use it when |
|---|---|---|
| From account | Sign in to your DeepSeek account in DSH, and DSH fetches your chat history | Most cases; you export nothing by hand |
| Upload ZIP file | Export your chat history on the DeepSeek website, then give the ZIP file to DSH | You prefer not to sign in to the account in DSH, or you already have an export file |

## Open the import dialog

1. Open **Settings → General**.
2. In the **Data management** group, find **Import DeepSeek chats** and select **Import**.

![The Data management group in General settings: the Import DeepSeek chats row and its Import button](deepseek-chat-import-settings.png)

## Way 1: import from your account

1. The dialog opens on **From account**, and the card shows the DeepSeek account that is signed in. When no account is signed in, the card has a **Sign in** button: select it, finish signing in, and return to this dialog.
2. Under **Import into**, choose the workspace that receives the sessions. The default is the workspace of the session you have open; choose **Add workspace…** to use another directory.
3. Select **Import**. DSH asks DeepSeek to export your chat history, downloads the export when it is ready, and writes the sessions. The dialog shows the progress of each stage.
4. When the import finishes, the dialog states how many sessions it imported. Select **Done**.

![The import dialog on From account: the account card, Import into, and the Import button](deepseek-chat-import-account.png)

A long chat history can take DeepSeek a few minutes to export. You can close the dialog in the meantime, and the export continues; select **Import** again later to keep waiting for that export, or to download it once it has finished.

## Way 2: upload a ZIP file

### Export your chat history on the DeepSeek website

1. Sign in to [chat.deepseek.com](https://chat.deepseek.com/) in a browser, open **Settings**, and select **Data**.
2. Start an export in the **Export data** row. When the export finishes, the row shows when it was exported and when it expires, and a **Download** button appears.
3. Select **Download** and save the `deepseek_data-*.zip` file; do not extract it.

![Settings on the DeepSeek website: the Export data row in the Data section and its Download button](deepseek-chat-import-website-export.png)

The export file can be downloaded until the expiry time shown. When the export has expired, or when you need newer conversations in it, select **Re-exporting** in that row.

### Upload it in DSH

1. In the import dialog, select **Upload ZIP file**.
2. Drop the ZIP file on the dashed area, or select the area to choose the file.
3. Under **Import into**, choose a workspace, then select **Import**. The dialog shows the upload and import progress, and then states how many sessions it imported.

![The import dialog on Upload ZIP file: the chosen export file, Import into, and the Import button](deepseek-chat-import-upload.png)

## Continue an imported conversation

The imported sessions appear under the workspace you chose, with the titles and times they have on the DeepSeek website. Open one to see the original questions, reasoning, web searches, and answers; send a new message in the composer to continue, and the model sees the earlier content. Continuing needs an available model: sign in to your DeepSeek account, or [configure a model](./providers.md).

Before you send the first new message, you can choose a mode for the session with the mode button in the composer. Choose [Chat mode](#chat-mode) for a conversation like the one on the DeepSeek website. Choose **Agent Mode** to turn the conversation into a report, analyze files or edit code.

![An imported session: the three imported sessions on the left, and a notice above the composer that the mode can be switched before the conversation starts](deepseek-chat-import-continue.png)

After the new message is sent, the mode of the session can no longer be changed.

<a id="chat-mode"></a>
## Chat mode

Importing conversations leaves your settings unchanged. When you open an imported conversation with no mode set, Chat mode becomes available unless you turned it off. Your default stays the same. To show or hide Chat, use **Settings → Session modes → Advanced settings → Enable Chat mode**. If Chat is the default, choose another default before turning it off.

- **Thinking**: the model thinks before it answers. Select the **Completed** row above an answer to expand the reasoning and the searches.
- **Web search**: when a question needs current information, the model searches the web and reads links, then answers from them.
- **Conversation only**: it does not read or change files in the workspace or run commands. Choose **Agent Mode** when you need DSH to change files or run commands.

Choose Chat mode in these places:

- An imported session: before you send the first new message, select the mode button in the composer and choose **Chat mode**.
- A new session: choose **Chat mode** in the mode menu above the composer, beside the workspace.

![The mode menu in the composer of an imported session: the Chat mode item and its description](deepseek-chat-import-chat-mode.png)

## What is imported

- Each import takes the most recently updated conversations. The dialog states the limit, which is 1000 by default.
- The import runs once. Later conversations on the DeepSeek website are not synced to DSH.
- Importing again imports the most recently updated conversations once more, so conversations you already imported appear twice.
- For a conversation in which you edited a question or regenerated an answer, only the branch currently shown is imported.
- Images that the export file contains are imported; other uploaded files show only their name and size, because the export does not contain their content.

## Common messages

| Message | What to do |
|---|---|
| The export is not finished yet. Click Import again later to keep waiting for it. | DeepSeek is still exporting. Select **Import** again later. |
| This export was created on a given time. Later chats are not included. | The previous export was recent, so DeepSeek did not export again and this import used that export. Import again after a while when you need newer conversations. |
| The signed-in DeepSeek account has no chat history. | Check that DSH is signed in to the account you use on the DeepSeek website. |
| This is not a DeepSeek export, or the file is not a readable ZIP archive. | Upload the original ZIP file downloaded from the DeepSeek website. |
| Another import is running. Try again later. | Try again after the current import ends. |

For configuration fields and every failure reason, see the [import plugin reference](../../../packages/account/deepseek-chat-import/README.md).
