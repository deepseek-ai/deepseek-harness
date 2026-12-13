<!-- 由 scripts/gen-module-graph.ts 生成——请勿手工编辑。
     运行 `pnpm run gen-module-graph` 重新生成。 -->

# 共享实例依赖关系图

[English](module-graph.md) | 中文

`@deepseek-ai/dsh-*` harness 包之间的 peer 依赖关系。peer 表示消费端需要提供共享实例，不包括普通运行时 dependency 或仅开发期关系。该图按 `packages/<group>/<pkg>` 层级分组；边 `a --> b` 表示包 `a` peer 依赖包 `b`。名称中的 `@deepseek-ai/dsh-` 前缀已移除。

```mermaid
flowchart TD
  subgraph group_util["packages/util"]
    pkg_atomic_write["atomic-write"]
    pkg_brand["brand"]
    pkg_chunked_list["chunked-list"]
    pkg_deque["deque"]
    pkg_error["error"]
    pkg_home_paths["home-paths"]
    pkg_http_proxy["http-proxy"]
    pkg_launch_environment["launch-environment"]
    pkg_lazy_require["lazy-require"]
    pkg_native_command["native-command"]
    pkg_official_bundles["official-bundles"]
    pkg_output_retention["output-retention"]
    pkg_package_manifest["package-manifest"]
    pkg_plugin_detail["plugin-detail"]
    pkg_plugin_market_index["plugin-market-index"]
    pkg_timeout["timeout"]
    pkg_util_bwrap["util-bwrap"]
    pkg_util_code_language["util-code-language"]
    pkg_util_crypto["util-crypto"]
    pkg_util_file_drag["util-file-drag"]
    pkg_util_file_operations["util-file-operations"]
    pkg_util_ripgrep["util-ripgrep"]
    pkg_util_text_search["util-text-search"]
    pkg_util_time["util-time"]
    pkg_util_values["util-values"]
    pkg_util_workspace_path["util-workspace-path"]
  end
  subgraph group_llm["packages/llm"]
    pkg_deepseek_llm_api_extensions["deepseek-llm-api-extensions"]
    pkg_llm["llm"]
    pkg_llm_deepseek["llm-deepseek"]
    pkg_llm_deepseek_account["llm-deepseek-account"]
    pkg_llm_deepseek_api_key["llm-deepseek-api-key"]
    pkg_llm_pi_ai["llm-pi-ai"]
    pkg_llm_retry["llm-retry"]
    pkg_plugin_package_inventory_deepseek["plugin-package-inventory-deepseek"]
    pkg_token_meter["token-meter"]
  end
  subgraph group_core["packages/core"]
    pkg_agent["agent"]
    pkg_agent_default_model["agent-default-model"]
    pkg_agent_loop["agent-loop"]
    pkg_agent_tool_presentation["agent-tool-presentation"]
    pkg_scope["scope"]
    pkg_session["session"]
    pkg_session_data["session-data"]
    pkg_session_store["session-store"]
    pkg_system_prompt["system-prompt"]
    pkg_tool_registry_native["tool-registry-native"]
    pkg_tool_registry_ptc["tool-registry-ptc"]
    pkg_tools["tools"]
  end
  subgraph group_goal["packages/goal"]
    pkg_command_goal["command-goal"]
    pkg_goal["goal"]
    pkg_goal_round_driver["goal-round-driver"]
    pkg_tool_goal["tool-goal"]
  end
  subgraph group_fs["packages/fs"]
    pkg_fs["fs"]
    pkg_fs_exec_host["fs-exec-host"]
    pkg_fs_local["fs-local"]
    pkg_fs_observation_policy["fs-observation-policy"]
    pkg_fs_patch["fs-patch"]
    pkg_fs_sandbox["fs-sandbox"]
    pkg_tool_fs["tool-fs"]
    pkg_tool_fs_search["tool-fs-search"]
    pkg_tool_str_replace_editor["tool-str-replace-editor"]
  end
  subgraph group_skill["packages/skill"]
    pkg_skill["skill"]
    pkg_skill_filesystem["skill-filesystem"]
    pkg_skill_office["skill-office"]
    pkg_tool_skill["tool-skill"]
    pkg_tool_workspace_dependencies["tool-workspace-dependencies"]
  end
  subgraph group_subagent["packages/subagent"]
    pkg_subagent["subagent"]
    pkg_subagent_acp["subagent-acp"]
    pkg_subagent_claude_code["subagent-claude-code"]
    pkg_subagent_codex["subagent-codex"]
    pkg_subagent_dsh_sdk["subagent-dsh-sdk"]
    pkg_subagent_fork_in_process["subagent-fork-in-process"]
    pkg_subagent_spawn_in_process["subagent-spawn-in-process"]
    pkg_tool_subagent["tool-subagent"]
    pkg_tool_subagent_control["tool-subagent-control"]
  end
  subgraph group_web["packages/web"]
    pkg_tool_web["tool-web"]
    pkg_web["web"]
    pkg_web_deepseek_api["web-deepseek-api"]
    pkg_web_fetch_http["web-fetch-http"]
    pkg_web_search_deepseek["web-search-deepseek"]
  end
  subgraph group_spill["packages/spill"]
    pkg_spill["spill"]
    pkg_spill_local["spill-local"]
    pkg_spill_policy["spill-policy"]
  end
  subgraph group_todo["packages/todo"]
    pkg_tool_todo["tool-todo"]
  end
  subgraph group_plan["packages/plan"]
    pkg_plan_mode["plan-mode"]
  end
  subgraph group_session_query["packages/session-query"]
    pkg_session_log_export["session-log-export"]
    pkg_session_query["session-query"]
    pkg_session_query_sqlite["session-query-sqlite"]
    pkg_tool_session_list["tool-session-list"]
  end
  subgraph group_acp["packages/acp"]
    pkg_acp["acp"]
  end
  subgraph group_account["packages/account"]
    pkg_deepseek_account["deepseek-account"]
    pkg_deepseek_auth["deepseek-auth"]
    pkg_deepseek_chat_import["deepseek-chat-import"]
  end
  subgraph group_api["packages/api"]
    pkg_api_gateway["api-gateway"]
    pkg_api_job_controller["api-job-controller"]
    pkg_api_remote_access["api-remote-access"]
    pkg_api_remotes["api-remotes"]
    pkg_api_session_controller["api-session-controller"]
    pkg_api_settings_controller["api-settings-controller"]
    pkg_api_terminal_controller["api-terminal-controller"]
    pkg_api_workspace_controller["api-workspace-controller"]
    pkg_api_workspace_files["api-workspace-files"]
  end
  subgraph group_attachment["packages/attachment"]
    pkg_attachment["attachment"]
    pkg_attachment_local["attachment-local"]
  end
  subgraph group_boot["packages/boot"]
    pkg_app_boot["app-boot"]
    pkg_cmdline["cmdline"]
    pkg_config_editor["config-editor"]
    pkg_hmr["hmr"]
    pkg_plugin_manager["plugin-manager"]
    pkg_plugin_market["plugin-market"]
    pkg_remote_config["remote-config"]
  end
  subgraph group_browser_use["packages/browser-use"]
    pkg_browser_use["browser-use"]
  end
  subgraph group_bundle["packages/bundle"]
    pkg_acp_app["acp-app"]
    pkg_base["base"]
    pkg_headless["headless"]
    pkg_sdk_app["sdk-app"]
    pkg_sdk_minimal["sdk-minimal"]
    pkg_sdk_preset["sdk-preset"]
    pkg_web_app["web-app"]
  end
  subgraph group_client["packages/client"]
    pkg_client_config["client-config"]
    pkg_client_connection["client-connection"]
    pkg_client_file_upload["client-file-upload"]
    pkg_client_hmr["client-hmr"]
    pkg_client_locale["client-locale"]
    pkg_client_modules["client-modules"]
    pkg_client_product_analytics["client-product-analytics"]
    pkg_client_remote_connection["client-remote-connection"]
    pkg_client_resources["client-resources"]
    pkg_client_script_realm["client-script-realm"]
    pkg_client_script_realm_iframe["client-script-realm-iframe"]
    pkg_client_shortcuts["client-shortcuts"]
    pkg_client_store["client-store"]
    pkg_client_ui_account_notifications["client-ui-account-notifications"]
    pkg_client_ui_action_cards["client-ui-action-cards"]
    pkg_client_ui_agent_preset["client-ui-agent-preset"]
    pkg_client_ui_agent_team["client-ui-agent-team"]
    pkg_client_ui_approval["client-ui-approval"]
    pkg_client_ui_attachment["client-ui-attachment"]
    pkg_client_ui_brand_official["client-ui-brand-official"]
    pkg_client_ui_chat["client-ui-chat"]
    pkg_client_ui_commands["client-ui-commands"]
    pkg_client_ui_connector_account["client-ui-connector-account"]
    pkg_client_ui_context_menu["client-ui-context-menu"]
    pkg_client_ui_conversation["client-ui-conversation"]
    pkg_client_ui_creation_recommendations["client-ui-creation-recommendations"]
    pkg_client_ui_deliverables["client-ui-deliverables"]
    pkg_client_ui_device_info["client-ui-device-info"]
    pkg_client_ui_directory_picker_browse["client-ui-directory-picker-browse"]
    pkg_client_ui_directory_picker_native["client-ui-directory-picker-native"]
    pkg_client_ui_dockkit["client-ui-dockkit"]
    pkg_client_ui_entry_customization["client-ui-entry-customization"]
    pkg_client_ui_file_actions["client-ui-file-actions"]
    pkg_client_ui_file_drag["client-ui-file-drag"]
    pkg_client_ui_goal["client-ui-goal"]
    pkg_client_ui_input_trigger["client-ui-input-trigger"]
    pkg_client_ui_jobs["client-ui-jobs"]
    pkg_client_ui_layout["client-ui-layout"]
    pkg_client_ui_message_feedback["client-ui-message-feedback"]
    pkg_client_ui_model_selection["client-ui-model-selection"]
    pkg_client_ui_open_in_app["client-ui-open-in-app"]
    pkg_client_ui_permission_presets["client-ui-permission-presets"]
    pkg_client_ui_plan["client-ui-plan"]
    pkg_client_ui_plugin_manager["client-ui-plugin-manager"]
    pkg_client_ui_plugin_market["client-ui-plugin-market"]
    pkg_client_ui_plugin_recommendations["client-ui-plugin-recommendations"]
    pkg_client_ui_primitives["client-ui-primitives"]
    pkg_client_ui_react["client-ui-react"]
    pkg_client_ui_reference["client-ui-reference"]
    pkg_client_ui_renderer["client-ui-renderer"]
    pkg_client_ui_responsive["client-ui-responsive"]
    pkg_client_ui_schedule["client-ui-schedule"]
    pkg_client_ui_secret_mask["client-ui-secret-mask"]
    pkg_client_ui_session["client-ui-session"]
    pkg_client_ui_session_panel["client-ui-session-panel"]
    pkg_client_ui_session_status["client-ui-session-status"]
    pkg_client_ui_settings["client-ui-settings"]
    pkg_client_ui_settings_account["client-ui-settings-account"]
    pkg_client_ui_settings_agent_loop["client-ui-settings-agent-loop"]
    pkg_client_ui_settings_general["client-ui-settings-general"]
    pkg_client_ui_settings_models["client-ui-settings-models"]
    pkg_client_ui_settings_session_log["client-ui-settings-session-log"]
    pkg_client_ui_settings_shell["client-ui-settings-shell"]
    pkg_client_ui_settings_subagent["client-ui-settings-subagent"]
    pkg_client_ui_settings_web_search["client-ui-settings-web-search"]
    pkg_client_ui_shortcuts["client-ui-shortcuts"]
    pkg_client_ui_sidebar["client-ui-sidebar"]
    pkg_client_ui_sidebar_browser["client-ui-sidebar-browser"]
    pkg_client_ui_sidebar_documentpreview["client-ui-sidebar-documentpreview"]
    pkg_client_ui_sidebar_files["client-ui-sidebar-files"]
    pkg_client_ui_sidebar_right["client-ui-sidebar-right"]
    pkg_client_ui_sidebar_terminal["client-ui-sidebar-terminal"]
    pkg_client_ui_skill["client-ui-skill"]
    pkg_client_ui_slots["client-ui-slots"]
    pkg_client_ui_subagent["client-ui-subagent"]
    pkg_client_ui_theme["client-ui-theme"]
    pkg_client_ui_tool["client-ui-tool"]
    pkg_client_ui_trajectory["client-ui-trajectory"]
    pkg_client_ui_user_questions["client-ui-user-questions"]
    pkg_client_ui_workflow_run["client-ui-workflow-run"]
    pkg_client_ui_workspace["client-ui-workspace"]
    pkg_client_web["client-web"]
  end
  subgraph group_compaction["packages/compaction"]
    pkg_command_compact["command-compact"]
    pkg_compaction["compaction"]
    pkg_compaction_basic["compaction-basic"]
    pkg_compaction_image_offload["compaction-image-offload"]
    pkg_compaction_tool_result_pruner["compaction-tool-result-pruner"]
  end
  subgraph group_computer_use["packages/computer-use"]
    pkg_app_cast["app-cast"]
    pkg_computer_use["computer-use"]
    pkg_cua["cua"]
    pkg_cua_animations["cua-animations"]
    pkg_cua_macos["cua-macos"]
    pkg_cua_mcp["cua-mcp"]
    pkg_cua_windows["cua-windows"]
  end
  subgraph group_connector["packages/connector"]
    pkg_cli_account["cli-account"]
    pkg_dingtalk["dingtalk"]
    pkg_feishu["feishu"]
    pkg_linear["linear"]
    pkg_notion["notion"]
    pkg_tencent_docs["tencent-docs"]
    pkg_tencent_meeting["tencent-meeting"]
    pkg_upstream_skills["upstream-skills"]
    pkg_wecom["wecom"]
  end
  subgraph group_context["packages/context"]
    pkg_agent_instructions["agent-instructions"]
    pkg_file_reference["file-reference"]
    pkg_file_reference_local["file-reference-local"]
    pkg_harness_dev_context["harness-dev-context"]
    pkg_latest_reminder["latest-reminder"]
    pkg_session_reference["session-reference"]
    pkg_time_context["time-context"]
    pkg_tmux_context["tmux-context"]
    pkg_working_directory_context["working-directory-context"]
  end
  subgraph group_credentials["packages/credentials"]
    pkg_authorization["authorization"]
    pkg_credentials["credentials"]
    pkg_credentials_local["credentials-local"]
  end
  subgraph group_deliverables["packages/deliverables"]
    pkg_deliverable_file_references["deliverable-file-references"]
    pkg_tool_present["tool-present"]
    pkg_workspace_changes["workspace-changes"]
  end
  subgraph group_document["packages/document"]
    pkg_office_kit["office-kit"]
    pkg_tool_document["tool-document"]
  end
  subgraph group_experimental["packages/experimental"]
    pkg_client_ui_connectors["client-ui-connectors"]
    pkg_client_ui_exec_host["client-ui-exec-host"]
    pkg_client_ui_im_connector["client-ui-im-connector"]
    pkg_client_ui_office_frame_forwarding["client-ui-office-frame-forwarding"]
    pkg_client_ui_read_aloud["client-ui-read-aloud"]
    pkg_client_ui_sidechat["client-ui-sidechat"]
    pkg_client_ui_slot_inspector["client-ui-slot-inspector"]
    pkg_exec_host["exec-host"]
    pkg_exec_host_local["exec-host-local"]
    pkg_exec_host_ssh["exec-host-ssh"]
    pkg_exec_host_ssh_config["exec-host-ssh-config"]
    pkg_experimental_api_speech_to_text["experimental-api-speech-to-text"]
    pkg_experimental_auto_review["experimental-auto-review"]
    pkg_experimental_badge_skill_bundle["experimental-badge-skill-bundle"]
    pkg_experimental_browser_use_chrome_devtools_mcp["experimental-browser-use-chrome-devtools-mcp"]
    pkg_experimental_browser_use_playwright_mcp["experimental-browser-use-playwright-mcp"]
    pkg_experimental_browser_use_runtime["experimental-browser-use-runtime"]
    pkg_experimental_browser_use_stagehand_native["experimental-browser-use-stagehand-native"]
    pkg_experimental_claude_code_mods["experimental-claude-code-mods"]
    pkg_experimental_client_ui_claude_code_mods["experimental-client-ui-claude-code-mods"]
    pkg_experimental_client_ui_cot_translation["experimental-client-ui-cot-translation"]
    pkg_experimental_client_ui_forge["experimental-client-ui-forge"]
    pkg_experimental_client_ui_stats["experimental-client-ui-stats"]
    pkg_experimental_client_ui_voice_input["experimental-client-ui-voice-input"]
    pkg_experimental_computer_use_cua_driver_mcp["experimental-computer-use-cua-driver-mcp"]
    pkg_experimental_computer_use_cua_driver_native["experimental-computer-use-cua-driver-native"]
    pkg_experimental_cot_translation_bundle["experimental-cot-translation-bundle"]
    pkg_experimental_forge["experimental-forge"]
    pkg_experimental_forge_bundle["experimental-forge-bundle"]
    pkg_experimental_forge_github["experimental-forge-github"]
    pkg_experimental_forge_session["experimental-forge-session"]
    pkg_experimental_inspector["experimental-inspector"]
    pkg_experimental_inspector_profile["experimental-inspector-profile"]
    pkg_experimental_liveshare["experimental-liveshare"]
    pkg_experimental_liveshare_protocol["experimental-liveshare-protocol"]
    pkg_experimental_plugin_market_bundle["experimental-plugin-market-bundle"]
    pkg_experimental_ralph_bundle["experimental-ralph-bundle"]
    pkg_experimental_session_inspector["experimental-session-inspector"]
    pkg_experimental_session_search["experimental-session-search"]
    pkg_experimental_session_titles_bundle["experimental-session-titles-bundle"]
    pkg_experimental_speech_to_text["experimental-speech-to-text"]
    pkg_experimental_speech_to_text_sensevoice["experimental-speech-to-text-sensevoice"]
    pkg_experimental_subagent_oar["experimental-subagent-oar"]
    pkg_experimental_terminal_bundle["experimental-terminal-bundle"]
    pkg_experimental_tool_subagent_oar["experimental-tool-subagent-oar"]
    pkg_experimental_tool_worktree["experimental-tool-worktree"]
    pkg_experimental_translator["experimental-translator"]
    pkg_experimental_voice_input_bundle["experimental-voice-input-bundle"]
    pkg_experimental_webworker_packer["experimental-webworker-packer"]
    pkg_experimental_webworker_runtime["experimental-webworker-runtime"]
    pkg_experimental_worktree["experimental-worktree"]
    pkg_forge_gitlab["forge-gitlab"]
    pkg_hook_protocol["hook-protocol"]
    pkg_hooks_claude_code["hooks-claude-code"]
    pkg_hooks_codex["hooks-codex"]
    pkg_im["im"]
    pkg_im_bundle["im-bundle"]
    pkg_im_connector["im-connector"]
    pkg_im_connector_lark["im-connector-lark"]
    pkg_im_connector_qq["im-connector-qq"]
    pkg_im_session_commands["im-session-commands"]
    pkg_im_telegram_store["im-telegram-store"]
    pkg_llm_mock["llm-mock"]
    pkg_office_frame_forwarding_bundle["office-frame-forwarding-bundle"]
    pkg_read_aloud["read-aloud"]
    pkg_read_aloud_bundle["read-aloud-bundle"]
    pkg_sandbox_policy_git["sandbox-policy-git"]
    pkg_session_auto_resume["session-auto-resume"]
    pkg_session_title_all_prompts_llm["session-title-all-prompts-llm"]
    pkg_skill_badge["skill-badge"]
    pkg_speech_to_text_deepseek["speech-to-text-deepseek"]
    pkg_terminal_panel["terminal-panel"]
    pkg_text_to_speech["text-to-speech"]
    pkg_text_to_speech_deepseek["text-to-speech-deepseek"]
    pkg_timeline["timeline"]
    pkg_tool_exec_host["tool-exec-host"]
    pkg_tool_ralph["tool-ralph"]
    pkg_tool_session_query["tool-session-query"]
    pkg_tool_terminal["tool-terminal"]
    pkg_webhook["webhook"]
    pkg_webhook_github["webhook-github"]
  end
  subgraph group_extensions["packages/extensions"]
    pkg_client_ui_cordis["client-ui-cordis"]
    pkg_cordis_client_runner["cordis-client-runner"]
    pkg_cordis_host_runner["cordis-host-runner"]
    pkg_creation_recommendations["creation-recommendations"]
    pkg_plugin_recommendations["plugin-recommendations"]
    pkg_tool_cordis["tool-cordis"]
  end
  subgraph group_feedback["packages/feedback"]
    pkg_command_feedback["command-feedback"]
    pkg_message_feedback["message-feedback"]
  end
  subgraph group_guard["packages/guard"]
    pkg_repeat_tool_reminder["repeat-tool-reminder"]
    pkg_tool_call_timeout_policy["tool-call-timeout-policy"]
  end
  subgraph group_host["packages/host"]
    pkg_device_hub["device-hub"]
    pkg_host_authentication_desktop["host-authentication-desktop"]
    pkg_host_authentication_token["host-authentication-token"]
    pkg_host_directory_picker["host-directory-picker"]
    pkg_host_directory_picker_auto["host-directory-picker-auto"]
    pkg_host_directory_picker_browse["host-directory-picker-browse"]
    pkg_host_directory_picker_native["host-directory-picker-native"]
    pkg_host_frontend_static["host-frontend-static"]
    pkg_host_open_in_app["host-open-in-app"]
    pkg_host_plugin_inventory["host-plugin-inventory"]
    pkg_host_product_telemetry_otel["host-product-telemetry-otel"]
    pkg_host_webserver["host-webserver"]
  end
  subgraph group_identity["packages/identity"]
    pkg_anonymous_user_id["anonymous-user-id"]
  end
  subgraph group_interaction["packages/interaction"]
    pkg_action_cards["action-cards"]
    pkg_commands["commands"]
    pkg_permission_presets["permission-presets"]
    pkg_tool_ask_user["tool-ask-user"]
    pkg_user_approval["user-approval"]
    pkg_user_questions["user-questions"]
  end
  subgraph group_jobs["packages/jobs"]
    pkg_jobs["jobs"]
    pkg_jobs_local["jobs-local"]
    pkg_tool_jobs["tool-jobs"]
  end
  subgraph group_lsp["packages/lsp"]
    pkg_lsp["lsp"]
    pkg_lsp_stdio["lsp-stdio"]
    pkg_tool_lsp["tool-lsp"]
  end
  subgraph group_mcp["packages/mcp"]
    pkg_mcp_account["mcp-account"]
    pkg_mcp_client["mcp-client"]
    pkg_mcp_manager["mcp-manager"]
    pkg_mcp_resources["mcp-resources"]
  end
  subgraph group_preset["packages/preset"]
    pkg_agent_preset["agent-preset"]
    pkg_agent_preset_registry["agent-preset-registry"]
    pkg_persona["persona"]
  end
  subgraph group_ptc_runtime["packages/ptc-runtime"]
    pkg_ptc_runtime["ptc-runtime"]
    pkg_ptc_runtime_node["ptc-runtime-node"]
  end
  subgraph group_sandbox["packages/sandbox"]
    pkg_sandbox["sandbox"]
    pkg_sandbox_local["sandbox-local"]
    pkg_sandbox_policy["sandbox-policy"]
    pkg_sandbox_windows_acl["sandbox-windows-acl"]
  end
  subgraph group_schedule["packages/schedule"]
    pkg_schedule["schedule"]
    pkg_tool_schedule["tool-schedule"]
  end
  subgraph group_sdk["packages/sdk"]
    pkg_sdk_client["sdk-client"]
    pkg_sdk_jsonrpc_server["sdk-jsonrpc-server"]
    pkg_sdk_protocol["sdk-protocol"]
  end
  subgraph group_session["packages/session"]
    pkg_message_quotes["message-quotes"]
    pkg_session_checkpoint_policy["session-checkpoint-policy"]
    pkg_session_data_persisted["session-data-persisted"]
    pkg_session_environment["session-environment"]
    pkg_session_format["session-format"]
    pkg_session_format_catalog["session-format-catalog"]
    pkg_session_format_v0_to_v1["session-format-v0-to-v1"]
    pkg_session_format_v1_to_v2["session-format-v1-to-v2"]
    pkg_session_format_v2_to_v3["session-format-v2-to-v3"]
    pkg_session_format_v3_to_v4["session-format-v3-to-v4"]
    pkg_session_log_deepseek["session-log-deepseek"]
    pkg_session_persistence["session-persistence"]
    pkg_session_persistence_jsonl["session-persistence-jsonl"]
    pkg_session_persistence_sqlite["session-persistence-sqlite"]
    pkg_session_projection["session-projection"]
    pkg_session_projection_cache["session-projection-cache"]
    pkg_session_stats["session-stats"]
    pkg_session_telemetry["session-telemetry"]
    pkg_session_telemetry_otel["session-telemetry-otel"]
    pkg_session_title["session-title"]
    pkg_session_title_first_prompt_llm["session-title-first-prompt-llm"]
    pkg_session_title_llm["session-title-llm"]
    pkg_session_turn_outline["session-turn-outline"]
    pkg_tool_session_control["tool-session-control"]
    pkg_working_directory["working-directory"]
  end
  subgraph group_settings["packages/settings"]
    pkg_settings["settings"]
  end
  subgraph group_shared_texture["packages/shared-texture"]
    pkg_frame_forwarding["frame-forwarding"]
    pkg_shared_texture["shared-texture"]
  end
  subgraph group_shell["packages/shell"]
    pkg_bash_local["bash-local"]
    pkg_bash_sandbox["bash-sandbox"]
    pkg_pwsh_local["pwsh-local"]
    pkg_pwsh_sandbox["pwsh-sandbox"]
    pkg_shell["shell"]
    pkg_shell_env["shell-env"]
    pkg_tool_bash["tool-bash"]
    pkg_tool_bash_persistent["tool-bash-persistent"]
    pkg_tool_pwsh["tool-pwsh"]
    pkg_tool_pwsh_persistent["tool-pwsh-persistent"]
  end
  subgraph group_ssh["packages/ssh"]
    pkg_fs_ssh["fs-ssh"]
    pkg_sandbox_ssh["sandbox-ssh"]
    pkg_ssh["ssh"]
    pkg_ssh_helper_runtime["ssh-helper-runtime"]
    pkg_subprocess_ssh["subprocess-ssh"]
  end
  subgraph group_storage["packages/storage"]
    pkg_storage["storage"]
    pkg_storage_domain["storage-domain"]
    pkg_storage_json["storage-json"]
    pkg_storage_sqlite["storage-sqlite"]
  end
  subgraph group_subprocess["packages/subprocess"]
    pkg_subprocess["subprocess"]
    pkg_subprocess_local["subprocess-local"]
    pkg_win32_process["win32-process"]
  end
  subgraph group_team["packages/team"]
    pkg_agent_team["agent-team"]
    pkg_tool_agent_team["tool-agent-team"]
  end
  subgraph group_telemetry["packages/telemetry"]
    pkg_host_environment["host-environment"]
    pkg_otel["otel"]
  end
  subgraph group_terminal["packages/terminal"]
    pkg_terminal["terminal"]
    pkg_terminal_bash["terminal-bash"]
  end
  subgraph group_test_support["packages/test-support"]
    pkg_agent_loop_testkit["agent-loop-testkit"]
    pkg_client_test_runtime["client-test-runtime"]
    pkg_llm_mock_server["llm-mock-server"]
    pkg_llm_replay["llm-replay"]
    pkg_loader_smoke["loader-smoke"]
    pkg_remote_mock["remote-mock"]
    pkg_session_snapshot["session-snapshot"]
    pkg_tool_testkit["tool-testkit"]
  end
  subgraph group_typert["packages/typert"]
    pkg_typert_generator["typert-generator"]
    pkg_typert_loader["typert-loader"]
    pkg_typert_protocol["typert-protocol"]
    pkg_typert_registry["typert-registry"]
  end
  subgraph group_workflow["packages/workflow"]
    pkg_tool_workflow["tool-workflow"]
    pkg_workflow["workflow"]
    pkg_workflow_ptc["workflow-ptc"]
  end
  subgraph group_workspace["packages/workspace"]
    pkg_workspace["workspace"]
  end
  pkg_atomic_write --> pkg_error
  pkg_llm --> pkg_error
  pkg_web --> pkg_error
  pkg_api_remotes --> pkg_scope
  pkg_api_workspace_files --> pkg_native_command
  pkg_attachment --> pkg_error
  pkg_app_boot --> pkg_home_paths
  pkg_app_boot --> pkg_launch_environment
  pkg_client_connection --> pkg_scope
  pkg_app_cast --> pkg_error
  pkg_cua_animations --> pkg_error
  pkg_credentials --> pkg_launch_environment
  pkg_client_ui_exec_host --> pkg_error
  pkg_experimental_computer_use_cua_driver_mcp --> pkg_computer_use
  pkg_experimental_inspector --> pkg_error
  pkg_device_hub --> pkg_error
  pkg_host_directory_picker_auto --> pkg_host_webserver
  pkg_anonymous_user_id --> pkg_brand
  pkg_anonymous_user_id --> pkg_home_paths
  pkg_storage_domain --> pkg_storage
  pkg_storage_json --> pkg_storage
  pkg_storage_sqlite --> pkg_storage
  pkg_subprocess --> pkg_error
  pkg_subprocess --> pkg_http_proxy
  pkg_win32_process --> pkg_error
  pkg_typert_loader --> pkg_typert_registry
  pkg_typert_protocol --> pkg_error
  pkg_util_ripgrep --> pkg_subprocess
  pkg_session --> pkg_llm
  pkg_skill --> pkg_error
  pkg_skill --> pkg_llm
  pkg_skill --> pkg_scope
  pkg_web_fetch_http --> pkg_timeout
  pkg_web_fetch_http --> pkg_web
  pkg_api_terminal_controller --> pkg_subprocess
  pkg_attachment_local --> pkg_attachment
  pkg_attachment_local --> pkg_home_paths
  pkg_hmr --> pkg_app_boot
  pkg_hmr --> pkg_cmdline
  pkg_remote_config --> pkg_storage_domain
  pkg_client_remote_connection --> pkg_credentials
  pkg_client_remote_connection --> pkg_device_hub
  pkg_client_remote_connection --> pkg_error
  pkg_client_remote_connection --> pkg_host_webserver
  pkg_cua_mcp --> pkg_app_boot
  pkg_cua_mcp --> pkg_attachment
  pkg_authorization --> pkg_credentials
  pkg_authorization --> pkg_error
  pkg_credentials_local --> pkg_atomic_write
  pkg_credentials_local --> pkg_credentials
  pkg_credentials_local --> pkg_home_paths
  pkg_credentials_local --> pkg_launch_environment
  pkg_exec_host --> pkg_llm
  pkg_experimental_webworker_runtime --> pkg_client_connection
  pkg_experimental_webworker_runtime --> pkg_client_modules
  pkg_experimental_webworker_runtime --> pkg_host_webserver
  pkg_im_telegram_store --> pkg_credentials
  pkg_im_telegram_store --> pkg_storage_domain
  pkg_llm_mock --> pkg_llm
  pkg_host_authentication_desktop --> pkg_client_connection
  pkg_host_authentication_token --> pkg_client_connection
  pkg_host_authentication_token --> pkg_device_hub
  pkg_host_authentication_token --> pkg_host_webserver
  pkg_host_frontend_static --> pkg_client_connection
  pkg_host_frontend_static --> pkg_host_webserver
  pkg_lsp --> pkg_llm
  pkg_subprocess_local --> pkg_subprocess
  pkg_subprocess_local --> pkg_timeout
  pkg_remote_mock --> pkg_typert_protocol
  pkg_session_data --> pkg_session
  pkg_skill_office --> pkg_skill
  pkg_spill --> pkg_llm
  pkg_spill --> pkg_session
  pkg_deepseek_account --> pkg_authorization
  pkg_deepseek_account --> pkg_brand
  pkg_deepseek_account --> pkg_credentials
  pkg_deepseek_account --> pkg_host_webserver
  pkg_deepseek_account --> pkg_typert_protocol
  pkg_deepseek_account --> pkg_util_values
  pkg_config_editor --> pkg_app_boot
  pkg_config_editor --> pkg_hmr
  pkg_upstream_skills --> pkg_skill
  pkg_exec_host_local --> pkg_exec_host
  pkg_exec_host_local --> pkg_subprocess
  pkg_exec_host_ssh --> pkg_exec_host
  pkg_exec_host_ssh --> pkg_llm
  pkg_exec_host_ssh --> pkg_subprocess
  pkg_skill_badge --> pkg_skill
  pkg_sandbox --> pkg_error
  pkg_sandbox --> pkg_llm
  pkg_sandbox --> pkg_session
  pkg_sandbox_windows_acl --> pkg_skill
  pkg_sandbox_windows_acl --> pkg_subprocess
  pkg_session_persistence --> pkg_session
  pkg_session_persistence --> pkg_timeout
  pkg_settings --> pkg_brand
  pkg_settings --> pkg_session
  pkg_session_snapshot --> pkg_http_proxy
  pkg_session_snapshot --> pkg_session
  pkg_util_bwrap --> pkg_sandbox
  pkg_session_store --> pkg_error
  pkg_session_store --> pkg_scope
  pkg_session_store --> pkg_session
  pkg_session_store --> pkg_session_data
  pkg_fs --> pkg_error
  pkg_fs --> pkg_sandbox
  pkg_spill_local --> pkg_spill
  pkg_session_log_export --> pkg_session
  pkg_session_log_export --> pkg_session_persistence
  pkg_deepseek_auth --> pkg_credentials
  pkg_deepseek_auth --> pkg_deepseek_account
  pkg_deepseek_auth --> pkg_error
  pkg_deepseek_auth --> pkg_launch_environment
  pkg_exec_host_ssh_config --> pkg_exec_host
  pkg_exec_host_ssh_config --> pkg_exec_host_ssh
  pkg_experimental_speech_to_text --> pkg_settings
  pkg_text_to_speech --> pkg_settings
  pkg_ptc_runtime --> pkg_attachment
  pkg_ptc_runtime --> pkg_error
  pkg_ptc_runtime --> pkg_sandbox
  pkg_sandbox_local --> pkg_llm
  pkg_sandbox_local --> pkg_sandbox
  pkg_sandbox_local --> pkg_session
  pkg_session_persistence_sqlite --> pkg_session
  pkg_session_persistence_sqlite --> pkg_session_persistence
  pkg_session_projection --> pkg_session
  pkg_session_projection --> pkg_session_data
  pkg_session_projection_cache --> pkg_session
  pkg_session_projection_cache --> pkg_session_data
  pkg_session_projection_cache --> pkg_storage_domain
  pkg_shell --> pkg_sandbox
  pkg_shell --> pkg_subprocess
  pkg_workspace --> pkg_error
  pkg_workspace --> pkg_session
  pkg_workspace --> pkg_session_persistence
  pkg_workspace --> pkg_storage
  pkg_workspace --> pkg_storage_domain
  pkg_workspace --> pkg_typert_protocol
  pkg_util_file_operations --> pkg_fs
  pkg_llm_deepseek --> pkg_anonymous_user_id
  pkg_llm_deepseek --> pkg_atomic_write
  pkg_llm_deepseek --> pkg_attachment
  pkg_llm_deepseek --> pkg_deepseek_llm_api_extensions
  pkg_llm_deepseek --> pkg_fs
  pkg_llm_deepseek --> pkg_home_paths
  pkg_llm_deepseek --> pkg_launch_environment
  pkg_llm_deepseek --> pkg_llm
  pkg_llm_deepseek --> pkg_timeout
  pkg_llm_pi_ai --> pkg_attachment
  pkg_llm_pi_ai --> pkg_authorization
  pkg_llm_pi_ai --> pkg_credentials
  pkg_llm_pi_ai --> pkg_fs
  pkg_llm_pi_ai --> pkg_launch_environment
  pkg_llm_pi_ai --> pkg_llm
  pkg_llm_pi_ai --> pkg_timeout
  pkg_system_prompt --> pkg_llm
  pkg_system_prompt --> pkg_scope
  pkg_system_prompt --> pkg_session
  pkg_system_prompt --> pkg_session_projection
  pkg_fs_exec_host --> pkg_fs
  pkg_fs_local --> pkg_fs
  pkg_fs_observation_policy --> pkg_fs
  pkg_skill_filesystem --> pkg_error
  pkg_skill_filesystem --> pkg_fs
  pkg_skill_filesystem --> pkg_home_paths
  pkg_skill_filesystem --> pkg_skill
  pkg_api_workspace_controller --> pkg_api_gateway
  pkg_api_workspace_controller --> pkg_client_connection
  pkg_api_workspace_controller --> pkg_error
  pkg_api_workspace_controller --> pkg_host_directory_picker
  pkg_api_workspace_controller --> pkg_session
  pkg_api_workspace_controller --> pkg_storage_domain
  pkg_api_workspace_controller --> pkg_typert_protocol
  pkg_api_workspace_controller --> pkg_workspace
  pkg_experimental_api_speech_to_text --> pkg_experimental_speech_to_text
  pkg_experimental_api_speech_to_text --> pkg_typert_protocol
  pkg_experimental_speech_to_text_sensevoice --> pkg_experimental_speech_to_text
  pkg_experimental_speech_to_text_sensevoice --> pkg_subprocess
  pkg_experimental_translator --> pkg_credentials
  pkg_experimental_translator --> pkg_launch_environment
  pkg_experimental_translator --> pkg_llm
  pkg_experimental_translator --> pkg_session
  pkg_experimental_translator --> pkg_session_persistence
  pkg_experimental_translator --> pkg_session_store
  pkg_experimental_translator --> pkg_timeout
  pkg_experimental_translator --> pkg_util_values
  pkg_hook_protocol --> pkg_session
  pkg_hook_protocol --> pkg_shell
  pkg_read_aloud --> pkg_llm
  pkg_read_aloud --> pkg_session
  pkg_read_aloud --> pkg_session_persistence
  pkg_read_aloud --> pkg_text_to_speech
  pkg_read_aloud --> pkg_typert_protocol
  pkg_speech_to_text_deepseek --> pkg_credentials
  pkg_speech_to_text_deepseek --> pkg_deepseek_auth
  pkg_speech_to_text_deepseek --> pkg_experimental_speech_to_text
  pkg_text_to_speech_deepseek --> pkg_credentials
  pkg_text_to_speech_deepseek --> pkg_deepseek_auth
  pkg_text_to_speech_deepseek --> pkg_text_to_speech
  pkg_action_cards --> pkg_llm
  pkg_action_cards --> pkg_session
  pkg_action_cards --> pkg_session_store
  pkg_action_cards --> pkg_typert_protocol
  pkg_lsp_stdio --> pkg_error
  pkg_lsp_stdio --> pkg_fs
  pkg_lsp_stdio --> pkg_llm
  pkg_lsp_stdio --> pkg_lsp
  pkg_lsp_stdio --> pkg_subprocess
  pkg_lsp_stdio --> pkg_timeout
  pkg_session_data_persisted --> pkg_error
  pkg_session_data_persisted --> pkg_session
  pkg_session_data_persisted --> pkg_session_data
  pkg_session_data_persisted --> pkg_session_persistence
  pkg_session_data_persisted --> pkg_session_projection_cache
  pkg_session_data_persisted --> pkg_session_store
  pkg_session_format_catalog --> pkg_session
  pkg_session_format_catalog --> pkg_session_store
  pkg_session_persistence_jsonl --> pkg_session
  pkg_session_persistence_jsonl --> pkg_session_persistence
  pkg_session_persistence_jsonl --> pkg_session_store
  pkg_session_stats --> pkg_llm
  pkg_session_stats --> pkg_session
  pkg_session_stats --> pkg_session_projection
  pkg_session_turn_outline --> pkg_llm
  pkg_session_turn_outline --> pkg_session
  pkg_session_turn_outline --> pkg_session_projection
  pkg_bash_local --> pkg_shell
  pkg_bash_local --> pkg_subprocess
  pkg_bash_local --> pkg_timeout
  pkg_pwsh_local --> pkg_shell
  pkg_pwsh_local --> pkg_subprocess
  pkg_pwsh_local --> pkg_timeout
  pkg_llm_deepseek_api_key --> pkg_credentials
  pkg_llm_deepseek_api_key --> pkg_deepseek_auth
  pkg_llm_deepseek_api_key --> pkg_launch_environment
  pkg_llm_deepseek_api_key --> pkg_llm
  pkg_llm_deepseek_api_key --> pkg_llm_deepseek
  pkg_agent --> pkg_llm
  pkg_agent --> pkg_scope
  pkg_agent --> pkg_session
  pkg_agent --> pkg_session_data
  pkg_agent --> pkg_session_projection
  pkg_agent --> pkg_system_prompt
  pkg_agent --> pkg_typert_protocol
  pkg_agent --> pkg_util_values
  pkg_agent --> pkg_workspace
  pkg_cli_account --> pkg_subprocess
  pkg_cli_account --> pkg_system_prompt
  pkg_deliverable_file_references --> pkg_system_prompt
  pkg_experimental_client_ui_cot_translation --> pkg_experimental_translator
  pkg_persona --> pkg_system_prompt
  pkg_llm_deepseek_account --> pkg_agent
  pkg_llm_deepseek_account --> pkg_deepseek_account
  pkg_llm_deepseek_account --> pkg_deepseek_auth
  pkg_llm_deepseek_account --> pkg_launch_environment
  pkg_llm_deepseek_account --> pkg_llm
  pkg_llm_deepseek_account --> pkg_llm_deepseek
  pkg_llm_retry --> pkg_agent
  pkg_llm_retry --> pkg_llm
  pkg_llm_retry --> pkg_session
  pkg_llm_retry --> pkg_session_projection
  pkg_llm_retry --> pkg_timeout
  pkg_agent_default_model --> pkg_agent
  pkg_agent_default_model --> pkg_llm
  pkg_goal --> pkg_agent
  pkg_goal --> pkg_llm
  pkg_goal --> pkg_scope
  pkg_goal --> pkg_session
  pkg_goal --> pkg_session_projection
  pkg_goal --> pkg_typert_protocol
  pkg_web_deepseek_api --> pkg_agent
  pkg_web_deepseek_api --> pkg_credentials
  pkg_web_deepseek_api --> pkg_deepseek_auth
  pkg_web_deepseek_api --> pkg_error
  pkg_web_deepseek_api --> pkg_llm
  pkg_web_deepseek_api --> pkg_session
  pkg_web_deepseek_api --> pkg_web
  pkg_web_search_deepseek --> pkg_agent
  pkg_web_search_deepseek --> pkg_credentials
  pkg_web_search_deepseek --> pkg_deepseek_auth
  pkg_web_search_deepseek --> pkg_launch_environment
  pkg_web_search_deepseek --> pkg_session
  pkg_web_search_deepseek --> pkg_web
  pkg_dingtalk --> pkg_cli_account
  pkg_dingtalk --> pkg_skill
  pkg_feishu --> pkg_cli_account
  pkg_feishu --> pkg_skill
  pkg_feishu --> pkg_subprocess
  pkg_tencent_meeting --> pkg_cli_account
  pkg_tencent_meeting --> pkg_upstream_skills
  pkg_wecom --> pkg_cli_account
  pkg_wecom --> pkg_upstream_skills
  pkg_file_reference --> pkg_agent
  pkg_file_reference --> pkg_typert_protocol
  pkg_harness_dev_context --> pkg_agent
  pkg_harness_dev_context --> pkg_session
  pkg_harness_dev_context --> pkg_session_projection
  pkg_harness_dev_context --> pkg_system_prompt
  pkg_latest_reminder --> pkg_agent
  pkg_latest_reminder --> pkg_llm
  pkg_time_context --> pkg_agent
  pkg_time_context --> pkg_llm
  pkg_time_context --> pkg_session
  pkg_time_context --> pkg_session_projection
  pkg_time_context --> pkg_util_time
  pkg_tmux_context --> pkg_agent
  pkg_tmux_context --> pkg_session
  pkg_tmux_context --> pkg_session_projection
  pkg_tmux_context --> pkg_shell
  pkg_commands --> pkg_agent
  pkg_commands --> pkg_attachment
  pkg_commands --> pkg_llm
  pkg_commands --> pkg_scope
  pkg_commands --> pkg_session
  pkg_commands --> pkg_typert_protocol
  pkg_user_approval --> pkg_agent
  pkg_user_approval --> pkg_llm
  pkg_user_approval --> pkg_scope
  pkg_user_approval --> pkg_session
  pkg_user_approval --> pkg_session_projection
  pkg_user_approval --> pkg_system_prompt
  pkg_user_questions --> pkg_agent
  pkg_user_questions --> pkg_llm
  pkg_user_questions --> pkg_scope
  pkg_user_questions --> pkg_session
  pkg_user_questions --> pkg_session_projection
  pkg_user_questions --> pkg_typert_protocol
  pkg_jobs --> pkg_agent
  pkg_jobs --> pkg_error
  pkg_jobs --> pkg_session
  pkg_jobs --> pkg_workspace
  pkg_sandbox_policy --> pkg_agent
  pkg_sandbox_policy --> pkg_sandbox
  pkg_sandbox_policy --> pkg_session
  pkg_sandbox_policy --> pkg_session_projection
  pkg_sandbox_policy --> pkg_system_prompt
  pkg_session_telemetry --> pkg_agent
  pkg_session_telemetry --> pkg_session
  pkg_session_title --> pkg_agent
  pkg_session_title --> pkg_llm
  pkg_session_title --> pkg_session
  pkg_session_title --> pkg_session_projection
  pkg_working_directory --> pkg_agent
  pkg_working_directory --> pkg_error
  pkg_working_directory --> pkg_fs
  pkg_working_directory --> pkg_llm
  pkg_working_directory --> pkg_session
  pkg_working_directory --> pkg_session_projection
  pkg_terminal --> pkg_agent
  pkg_terminal --> pkg_error
  pkg_loader_smoke --> pkg_agent
  pkg_loader_smoke --> pkg_http_proxy
  pkg_loader_smoke --> pkg_llm
  pkg_loader_smoke --> pkg_session
  pkg_workflow --> pkg_agent
  pkg_workflow --> pkg_llm
  pkg_workflow --> pkg_session
  pkg_tools --> pkg_agent
  pkg_tools --> pkg_error
  pkg_tools --> pkg_llm
  pkg_tools --> pkg_scope
  pkg_tools --> pkg_session
  pkg_tools --> pkg_system_prompt
  pkg_tools --> pkg_user_approval
  pkg_command_goal --> pkg_commands
  pkg_command_goal --> pkg_goal
  pkg_command_goal --> pkg_llm
  pkg_fs_sandbox --> pkg_fs
  pkg_fs_sandbox --> pkg_fs_local
  pkg_fs_sandbox --> pkg_sandbox
  pkg_fs_sandbox --> pkg_sandbox_policy
  pkg_compaction --> pkg_commands
  pkg_compaction --> pkg_llm
  pkg_compaction --> pkg_session
  pkg_file_reference_local --> pkg_agent
  pkg_file_reference_local --> pkg_file_reference
  pkg_file_reference_local --> pkg_system_prompt
  pkg_file_reference_local --> pkg_working_directory
  pkg_working_directory_context --> pkg_agent
  pkg_working_directory_context --> pkg_system_prompt
  pkg_working_directory_context --> pkg_working_directory
  pkg_sandbox_policy_git --> pkg_agent
  pkg_sandbox_policy_git --> pkg_fs
  pkg_sandbox_policy_git --> pkg_sandbox_policy
  pkg_sandbox_policy_git --> pkg_session
  pkg_sandbox_policy_git --> pkg_working_directory
  pkg_command_feedback --> pkg_anonymous_user_id
  pkg_command_feedback --> pkg_commands
  pkg_command_feedback --> pkg_session
  pkg_command_feedback --> pkg_typert_protocol
  pkg_permission_presets --> pkg_agent
  pkg_permission_presets --> pkg_commands
  pkg_permission_presets --> pkg_sandbox
  pkg_permission_presets --> pkg_sandbox_policy
  pkg_permission_presets --> pkg_session
  pkg_permission_presets --> pkg_session_projection
  pkg_permission_presets --> pkg_shell
  pkg_permission_presets --> pkg_typert_protocol
  pkg_permission_presets --> pkg_user_approval
  pkg_jobs_local --> pkg_agent
  pkg_jobs_local --> pkg_jobs
  pkg_jobs_local --> pkg_scope
  pkg_jobs_local --> pkg_timeout
  pkg_ptc_runtime_node --> pkg_fs
  pkg_ptc_runtime_node --> pkg_ptc_runtime
  pkg_ptc_runtime_node --> pkg_sandbox
  pkg_ptc_runtime_node --> pkg_sandbox_policy
  pkg_ptc_runtime_node --> pkg_session
  pkg_ptc_runtime_node --> pkg_subprocess
  pkg_ptc_runtime_node --> pkg_timeout
  pkg_session_environment --> pkg_agent
  pkg_session_environment --> pkg_fs
  pkg_session_environment --> pkg_sandbox_policy
  pkg_session_environment --> pkg_session
  pkg_session_environment --> pkg_system_prompt
  pkg_session_environment --> pkg_working_directory
  pkg_session_environment --> pkg_workspace
  pkg_session_title_llm --> pkg_llm
  pkg_session_title_llm --> pkg_session
  pkg_session_title_llm --> pkg_session_title
  pkg_session_title_llm --> pkg_timeout
  pkg_bash_sandbox --> pkg_bash_local
  pkg_bash_sandbox --> pkg_sandbox
  pkg_bash_sandbox --> pkg_sandbox_policy
  pkg_bash_sandbox --> pkg_shell
  pkg_pwsh_sandbox --> pkg_pwsh_local
  pkg_pwsh_sandbox --> pkg_sandbox
  pkg_pwsh_sandbox --> pkg_sandbox_policy
  pkg_pwsh_sandbox --> pkg_shell
  pkg_otel --> pkg_sandbox
  pkg_otel --> pkg_sandbox_policy
  pkg_otel --> pkg_session
  pkg_otel --> pkg_shell
  pkg_otel --> pkg_subprocess
  pkg_otel --> pkg_working_directory
  pkg_terminal_bash --> pkg_agent
  pkg_terminal_bash --> pkg_sandbox
  pkg_terminal_bash --> pkg_sandbox_policy
  pkg_terminal_bash --> pkg_session
  pkg_terminal_bash --> pkg_subprocess
  pkg_terminal_bash --> pkg_terminal
  pkg_terminal_bash --> pkg_working_directory
  pkg_agent_loop --> pkg_agent
  pkg_agent_loop --> pkg_llm
  pkg_agent_loop --> pkg_scope
  pkg_agent_loop --> pkg_session
  pkg_agent_loop --> pkg_session_data
  pkg_agent_loop --> pkg_session_projection
  pkg_agent_loop --> pkg_session_store
  pkg_agent_loop --> pkg_system_prompt
  pkg_agent_loop --> pkg_tools
  pkg_agent_tool_presentation --> pkg_tools
  pkg_tool_registry_native --> pkg_tools
  pkg_tool_registry_ptc --> pkg_agent
  pkg_tool_registry_ptc --> pkg_error
  pkg_tool_registry_ptc --> pkg_llm
  pkg_tool_registry_ptc --> pkg_ptc_runtime
  pkg_tool_registry_ptc --> pkg_sandbox
  pkg_tool_registry_ptc --> pkg_sandbox_policy
  pkg_tool_registry_ptc --> pkg_scope
  pkg_tool_registry_ptc --> pkg_session
  pkg_tool_registry_ptc --> pkg_tools
  pkg_tool_registry_ptc --> pkg_user_approval
  pkg_tool_registry_ptc --> pkg_working_directory
  pkg_tool_goal --> pkg_agent
  pkg_tool_goal --> pkg_goal
  pkg_tool_goal --> pkg_llm
  pkg_tool_goal --> pkg_session
  pkg_tool_goal --> pkg_session_projection
  pkg_tool_goal --> pkg_system_prompt
  pkg_tool_goal --> pkg_tools
  pkg_tool_fs --> pkg_attachment
  pkg_tool_fs --> pkg_error
  pkg_tool_fs --> pkg_fs
  pkg_tool_fs --> pkg_llm
  pkg_tool_fs --> pkg_sandbox
  pkg_tool_fs --> pkg_sandbox_policy
  pkg_tool_fs --> pkg_session
  pkg_tool_fs --> pkg_session_store
  pkg_tool_fs --> pkg_system_prompt
  pkg_tool_fs --> pkg_tools
  pkg_tool_fs --> pkg_user_approval
  pkg_tool_fs --> pkg_working_directory
  pkg_tool_fs_search --> pkg_llm
  pkg_tool_fs_search --> pkg_output_retention
  pkg_tool_fs_search --> pkg_session
  pkg_tool_fs_search --> pkg_spill
  pkg_tool_fs_search --> pkg_subprocess
  pkg_tool_fs_search --> pkg_system_prompt
  pkg_tool_fs_search --> pkg_timeout
  pkg_tool_fs_search --> pkg_tools
  pkg_tool_fs_search --> pkg_working_directory
  pkg_tool_str_replace_editor --> pkg_fs
  pkg_tool_str_replace_editor --> pkg_output_retention
  pkg_tool_str_replace_editor --> pkg_sandbox
  pkg_tool_str_replace_editor --> pkg_sandbox_policy
  pkg_tool_str_replace_editor --> pkg_tools
  pkg_tool_skill --> pkg_agent
  pkg_tool_skill --> pkg_llm
  pkg_tool_skill --> pkg_skill
  pkg_tool_skill --> pkg_tools
  pkg_tool_skill --> pkg_working_directory
  pkg_tool_workspace_dependencies --> pkg_error
  pkg_tool_workspace_dependencies --> pkg_tools
  pkg_tool_web --> pkg_agent
  pkg_tool_web --> pkg_llm
  pkg_tool_web --> pkg_system_prompt
  pkg_tool_web --> pkg_tools
  pkg_tool_web --> pkg_web
  pkg_tool_todo --> pkg_agent
  pkg_tool_todo --> pkg_llm
  pkg_tool_todo --> pkg_session
  pkg_tool_todo --> pkg_session_projection
  pkg_tool_todo --> pkg_tools
  pkg_plan_mode --> pkg_agent
  pkg_plan_mode --> pkg_commands
  pkg_plan_mode --> pkg_error
  pkg_plan_mode --> pkg_llm
  pkg_plan_mode --> pkg_session
  pkg_plan_mode --> pkg_session_projection
  pkg_plan_mode --> pkg_system_prompt
  pkg_plan_mode --> pkg_tools
  pkg_plan_mode --> pkg_user_questions
  pkg_command_compact --> pkg_commands
  pkg_command_compact --> pkg_compaction
  pkg_compaction_image_offload --> pkg_agent
  pkg_compaction_image_offload --> pkg_compaction
  pkg_compaction_image_offload --> pkg_llm
  pkg_compaction_image_offload --> pkg_session
  pkg_cua_macos --> pkg_agent
  pkg_cua_macos --> pkg_computer_use
  pkg_cua_macos --> pkg_llm
  pkg_cua_macos --> pkg_subprocess
  pkg_cua_macos --> pkg_system_prompt
  pkg_cua_macos --> pkg_tools
  pkg_cua_macos --> pkg_user_questions
  pkg_cua_windows --> pkg_agent
  pkg_cua_windows --> pkg_computer_use
  pkg_cua_windows --> pkg_subprocess
  pkg_cua_windows --> pkg_system_prompt
  pkg_cua_windows --> pkg_tools
  pkg_cua_windows --> pkg_user_questions
  pkg_agent_instructions --> pkg_agent
  pkg_agent_instructions --> pkg_fs
  pkg_agent_instructions --> pkg_home_paths
  pkg_agent_instructions --> pkg_llm
  pkg_agent_instructions --> pkg_session
  pkg_agent_instructions --> pkg_tools
  pkg_agent_instructions --> pkg_working_directory
  pkg_tool_present --> pkg_agent
  pkg_tool_present --> pkg_fs
  pkg_tool_present --> pkg_llm
  pkg_tool_present --> pkg_session
  pkg_tool_present --> pkg_tools
  pkg_tool_present --> pkg_working_directory
  pkg_workspace_changes --> pkg_agent
  pkg_workspace_changes --> pkg_fs
  pkg_workspace_changes --> pkg_session
  pkg_workspace_changes --> pkg_subprocess
  pkg_workspace_changes --> pkg_tools
  pkg_workspace_changes --> pkg_working_directory
  pkg_experimental_browser_use_chrome_devtools_mcp --> pkg_agent
  pkg_experimental_browser_use_chrome_devtools_mcp --> pkg_browser_use
  pkg_experimental_browser_use_chrome_devtools_mcp --> pkg_system_prompt
  pkg_experimental_browser_use_chrome_devtools_mcp --> pkg_tools
  pkg_experimental_browser_use_chrome_devtools_mcp --> pkg_working_directory
  pkg_experimental_browser_use_playwright_mcp --> pkg_agent
  pkg_experimental_browser_use_playwright_mcp --> pkg_browser_use
  pkg_experimental_browser_use_playwright_mcp --> pkg_system_prompt
  pkg_experimental_browser_use_playwright_mcp --> pkg_tools
  pkg_experimental_browser_use_playwright_mcp --> pkg_working_directory
  pkg_experimental_browser_use_stagehand_native --> pkg_agent
  pkg_experimental_browser_use_stagehand_native --> pkg_browser_use
  pkg_experimental_browser_use_stagehand_native --> pkg_error
  pkg_experimental_browser_use_stagehand_native --> pkg_system_prompt
  pkg_experimental_browser_use_stagehand_native --> pkg_tools
  pkg_experimental_computer_use_cua_driver_native --> pkg_computer_use
  pkg_experimental_computer_use_cua_driver_native --> pkg_error
  pkg_experimental_computer_use_cua_driver_native --> pkg_system_prompt
  pkg_experimental_computer_use_cua_driver_native --> pkg_tools
  pkg_experimental_liveshare --> pkg_error
  pkg_experimental_liveshare --> pkg_fs
  pkg_experimental_liveshare --> pkg_scope
  pkg_experimental_liveshare --> pkg_tools
  pkg_hooks_codex --> pkg_agent
  pkg_hooks_codex --> pkg_hook_protocol
  pkg_hooks_codex --> pkg_llm
  pkg_hooks_codex --> pkg_session
  pkg_hooks_codex --> pkg_tools
  pkg_hooks_codex --> pkg_working_directory
  pkg_session_title_all_prompts_llm --> pkg_llm
  pkg_session_title_all_prompts_llm --> pkg_session
  pkg_session_title_all_prompts_llm --> pkg_session_title
  pkg_session_title_all_prompts_llm --> pkg_session_title_llm
  pkg_terminal_panel --> pkg_api_terminal_controller
  pkg_terminal_panel --> pkg_output_retention
  pkg_terminal_panel --> pkg_terminal
  pkg_terminal_panel --> pkg_tools
  pkg_timeline --> pkg_error
  pkg_timeline --> pkg_scope
  pkg_timeline --> pkg_session_store
  pkg_timeline --> pkg_tools
  pkg_tool_exec_host --> pkg_agent
  pkg_tool_exec_host --> pkg_exec_host
  pkg_tool_exec_host --> pkg_llm
  pkg_tool_exec_host --> pkg_scope
  pkg_tool_exec_host --> pkg_session
  pkg_tool_exec_host --> pkg_session_projection
  pkg_tool_exec_host --> pkg_system_prompt
  pkg_tool_exec_host --> pkg_tools
  pkg_tool_exec_host --> pkg_working_directory
  pkg_tool_terminal --> pkg_agent
  pkg_tool_terminal --> pkg_jobs
  pkg_tool_terminal --> pkg_llm
  pkg_tool_terminal --> pkg_output_retention
  pkg_tool_terminal --> pkg_system_prompt
  pkg_tool_terminal --> pkg_terminal
  pkg_tool_terminal --> pkg_tools
  pkg_tool_terminal --> pkg_working_directory
  pkg_cordis_host_runner --> pkg_agent
  pkg_cordis_host_runner --> pkg_app_boot
  pkg_cordis_host_runner --> pkg_error
  pkg_cordis_host_runner --> pkg_llm
  pkg_cordis_host_runner --> pkg_scope
  pkg_cordis_host_runner --> pkg_session
  pkg_cordis_host_runner --> pkg_tools
  pkg_cordis_host_runner --> pkg_typert_protocol
  pkg_message_feedback --> pkg_command_feedback
  pkg_message_feedback --> pkg_llm
  pkg_message_feedback --> pkg_session
  pkg_message_feedback --> pkg_session_projection
  pkg_message_feedback --> pkg_typert_protocol
  pkg_repeat_tool_reminder --> pkg_agent
  pkg_repeat_tool_reminder --> pkg_tools
  pkg_tool_call_timeout_policy --> pkg_llm
  pkg_tool_call_timeout_policy --> pkg_timeout
  pkg_tool_call_timeout_policy --> pkg_tools
  pkg_host_product_telemetry_otel --> pkg_otel
  pkg_tool_ask_user --> pkg_agent
  pkg_tool_ask_user --> pkg_tools
  pkg_tool_ask_user --> pkg_user_questions
  pkg_tool_jobs --> pkg_agent
  pkg_tool_jobs --> pkg_jobs
  pkg_tool_jobs --> pkg_llm
  pkg_tool_jobs --> pkg_output_retention
  pkg_tool_jobs --> pkg_system_prompt
  pkg_tool_jobs --> pkg_tools
  pkg_tool_lsp --> pkg_llm
  pkg_tool_lsp --> pkg_lsp
  pkg_tool_lsp --> pkg_system_prompt
  pkg_tool_lsp --> pkg_timeout
  pkg_tool_lsp --> pkg_tools
  pkg_tool_lsp --> pkg_working_directory
  pkg_mcp_resources --> pkg_llm
  pkg_mcp_resources --> pkg_scope
  pkg_mcp_resources --> pkg_system_prompt
  pkg_mcp_resources --> pkg_tools
  pkg_agent_preset_registry --> pkg_agent
  pkg_agent_preset_registry --> pkg_scope
  pkg_agent_preset_registry --> pkg_session
  pkg_agent_preset_registry --> pkg_session_projection
  pkg_agent_preset_registry --> pkg_settings
  pkg_agent_preset_registry --> pkg_system_prompt
  pkg_agent_preset_registry --> pkg_tools
  pkg_agent_preset_registry --> pkg_typert_protocol
  pkg_session_checkpoint_policy --> pkg_agent
  pkg_session_checkpoint_policy --> pkg_llm
  pkg_session_checkpoint_policy --> pkg_session
  pkg_session_checkpoint_policy --> pkg_session_persistence
  pkg_session_checkpoint_policy --> pkg_tools
  pkg_session_log_deepseek --> pkg_deepseek_llm_api_extensions
  pkg_session_log_deepseek --> pkg_otel
  pkg_session_log_deepseek --> pkg_session
  pkg_session_title_first_prompt_llm --> pkg_llm
  pkg_session_title_first_prompt_llm --> pkg_session
  pkg_session_title_first_prompt_llm --> pkg_session_title
  pkg_session_title_first_prompt_llm --> pkg_session_title_llm
  pkg_shell_env --> pkg_app_boot
  pkg_shell_env --> pkg_error
  pkg_shell_env --> pkg_home_paths
  pkg_shell_env --> pkg_shell
  pkg_shell_env --> pkg_tools
  pkg_tool_bash_persistent --> pkg_agent
  pkg_tool_bash_persistent --> pkg_output_retention
  pkg_tool_bash_persistent --> pkg_terminal
  pkg_tool_bash_persistent --> pkg_timeout
  pkg_tool_bash_persistent --> pkg_tools
  pkg_tool_bash_persistent --> pkg_working_directory
  pkg_tool_pwsh_persistent --> pkg_agent
  pkg_tool_pwsh_persistent --> pkg_output_retention
  pkg_tool_pwsh_persistent --> pkg_terminal
  pkg_tool_pwsh_persistent --> pkg_timeout
  pkg_tool_pwsh_persistent --> pkg_tools
  pkg_tool_pwsh_persistent --> pkg_working_directory
  pkg_ssh --> pkg_brand
  pkg_ssh --> pkg_fs
  pkg_ssh --> pkg_fs_local
  pkg_ssh --> pkg_fs_sandbox
  pkg_ssh --> pkg_sandbox
  pkg_ssh --> pkg_sandbox_local
  pkg_ssh --> pkg_sandbox_policy
  pkg_ssh --> pkg_session_data_persisted
  pkg_ssh --> pkg_session_projection
  pkg_ssh --> pkg_subprocess
  pkg_ssh --> pkg_subprocess_local
  pkg_ssh --> pkg_util_values
  pkg_llm_replay --> pkg_compaction
  pkg_llm_replay --> pkg_deepseek_llm_api_extensions
  pkg_llm_replay --> pkg_llm
  pkg_llm_replay --> pkg_session
  pkg_tool_testkit --> pkg_llm
  pkg_tool_testkit --> pkg_tools
  pkg_tool_workflow --> pkg_agent
  pkg_tool_workflow --> pkg_jobs
  pkg_tool_workflow --> pkg_llm
  pkg_tool_workflow --> pkg_session
  pkg_tool_workflow --> pkg_system_prompt
  pkg_tool_workflow --> pkg_tools
  pkg_tool_workflow --> pkg_workflow
  pkg_plugin_package_inventory_deepseek --> pkg_agent
  pkg_plugin_package_inventory_deepseek --> pkg_agent_preset_registry
  pkg_plugin_package_inventory_deepseek --> pkg_deepseek_llm_api_extensions
  pkg_plugin_package_inventory_deepseek --> pkg_session
  pkg_token_meter --> pkg_compaction
  pkg_token_meter --> pkg_compaction_image_offload
  pkg_token_meter --> pkg_llm
  pkg_token_meter --> pkg_llm_retry
  pkg_token_meter --> pkg_session
  pkg_token_meter --> pkg_session_projection
  pkg_token_meter --> pkg_session_store
  pkg_session_query --> pkg_llm
  pkg_session_query --> pkg_session
  pkg_session_query --> pkg_session_data
  pkg_session_query --> pkg_session_persistence
  pkg_session_query --> pkg_session_projection
  pkg_session_query --> pkg_session_store
  pkg_session_query --> pkg_session_title
  pkg_session_query --> pkg_tool_todo
  pkg_deepseek_chat_import --> pkg_error
  pkg_deepseek_chat_import --> pkg_session
  pkg_deepseek_chat_import --> pkg_session_store
  pkg_deepseek_chat_import --> pkg_session_title
  pkg_deepseek_chat_import --> pkg_tool_web
  pkg_api_settings_controller --> pkg_agent_default_model
  pkg_api_settings_controller --> pkg_agent_preset_registry
  pkg_api_settings_controller --> pkg_credentials
  pkg_api_settings_controller --> pkg_llm
  pkg_api_settings_controller --> pkg_native_command
  pkg_api_settings_controller --> pkg_session
  pkg_api_settings_controller --> pkg_settings
  pkg_api_settings_controller --> pkg_typert_protocol
  pkg_web_app --> pkg_shell_env
  pkg_cua --> pkg_agent
  pkg_cua --> pkg_attachment
  pkg_cua --> pkg_error
  pkg_cua --> pkg_ptc_runtime_node
  pkg_cua --> pkg_scope
  pkg_cua --> pkg_tool_registry_ptc
  pkg_cua --> pkg_tools
  pkg_cua --> pkg_user_questions
  pkg_experimental_auto_review --> pkg_agent
  pkg_experimental_auto_review --> pkg_agent_instructions
  pkg_experimental_auto_review --> pkg_llm
  pkg_experimental_auto_review --> pkg_permission_presets
  pkg_experimental_auto_review --> pkg_session
  pkg_experimental_auto_review --> pkg_tools
  pkg_experimental_auto_review --> pkg_working_directory
  pkg_experimental_forge_session --> pkg_experimental_forge
  pkg_experimental_forge_session --> pkg_llm
  pkg_experimental_forge_session --> pkg_sandbox_policy
  pkg_experimental_forge_session --> pkg_session
  pkg_experimental_forge_session --> pkg_session_projection
  pkg_experimental_forge_session --> pkg_session_store
  pkg_experimental_forge_session --> pkg_shell
  pkg_experimental_forge_session --> pkg_shell_env
  pkg_experimental_forge_session --> pkg_tools
  pkg_im --> pkg_agent
  pkg_im --> pkg_agent_preset_registry
  pkg_im --> pkg_attachment
  pkg_im --> pkg_fs
  pkg_im --> pkg_llm
  pkg_im --> pkg_sandbox
  pkg_im --> pkg_sandbox_policy
  pkg_im --> pkg_session
  pkg_im --> pkg_session_persistence
  pkg_im --> pkg_storage_domain
  pkg_im --> pkg_tools
  pkg_im --> pkg_working_directory
  pkg_webhook --> pkg_agent
  pkg_webhook --> pkg_agent_default_model
  pkg_webhook --> pkg_agent_preset_registry
  pkg_webhook --> pkg_llm
  pkg_webhook --> pkg_permission_presets
  pkg_webhook --> pkg_session
  pkg_webhook --> pkg_session_title
  pkg_webhook --> pkg_workspace
  pkg_tool_cordis --> pkg_agent
  pkg_tool_cordis --> pkg_cordis_host_runner
  pkg_tool_cordis --> pkg_tools
  pkg_host_plugin_inventory --> pkg_agent_preset_registry
  pkg_host_plugin_inventory --> pkg_brand
  pkg_host_plugin_inventory --> pkg_typert_protocol
  pkg_mcp_client --> pkg_agent
  pkg_mcp_client --> pkg_attachment
  pkg_mcp_client --> pkg_authorization
  pkg_mcp_client --> pkg_credentials
  pkg_mcp_client --> pkg_error
  pkg_mcp_client --> pkg_host_webserver
  pkg_mcp_client --> pkg_llm
  pkg_mcp_client --> pkg_mcp_resources
  pkg_mcp_client --> pkg_output_retention
  pkg_mcp_client --> pkg_scope
  pkg_mcp_client --> pkg_subprocess
  pkg_mcp_client --> pkg_system_prompt
  pkg_mcp_client --> pkg_timeout
  pkg_mcp_client --> pkg_tools
  pkg_agent_preset --> pkg_agent_preset_registry
  pkg_session_telemetry_otel --> pkg_anonymous_user_id
  pkg_session_telemetry_otel --> pkg_command_feedback
  pkg_session_telemetry_otel --> pkg_llm
  pkg_session_telemetry_otel --> pkg_message_feedback
  pkg_session_telemetry_otel --> pkg_otel
  pkg_session_telemetry_otel --> pkg_session
  pkg_session_telemetry_otel --> pkg_session_store
  pkg_session_telemetry_otel --> pkg_session_telemetry
  pkg_tool_bash --> pkg_agent
  pkg_tool_bash --> pkg_jobs
  pkg_tool_bash --> pkg_llm
  pkg_tool_bash --> pkg_sandbox
  pkg_tool_bash --> pkg_sandbox_policy
  pkg_tool_bash --> pkg_shell
  pkg_tool_bash --> pkg_shell_env
  pkg_tool_bash --> pkg_subprocess
  pkg_tool_bash --> pkg_system_prompt
  pkg_tool_bash --> pkg_tools
  pkg_tool_bash --> pkg_user_approval
  pkg_tool_bash --> pkg_working_directory
  pkg_tool_pwsh --> pkg_agent
  pkg_tool_pwsh --> pkg_jobs
  pkg_tool_pwsh --> pkg_llm
  pkg_tool_pwsh --> pkg_sandbox
  pkg_tool_pwsh --> pkg_sandbox_policy
  pkg_tool_pwsh --> pkg_shell
  pkg_tool_pwsh --> pkg_shell_env
  pkg_tool_pwsh --> pkg_subprocess
  pkg_tool_pwsh --> pkg_system_prompt
  pkg_tool_pwsh --> pkg_tools
  pkg_tool_pwsh --> pkg_user_approval
  pkg_tool_pwsh --> pkg_working_directory
  pkg_fs_ssh --> pkg_fs
  pkg_fs_ssh --> pkg_sandbox
  pkg_fs_ssh --> pkg_sandbox_policy
  pkg_fs_ssh --> pkg_ssh
  pkg_sandbox_ssh --> pkg_sandbox
  pkg_sandbox_ssh --> pkg_ssh
  pkg_subprocess_ssh --> pkg_ssh
  pkg_subprocess_ssh --> pkg_subprocess
  pkg_subprocess_ssh --> pkg_subprocess_local
  pkg_agent_loop_testkit --> pkg_agent
  pkg_agent_loop_testkit --> pkg_agent_loop
  pkg_agent_loop_testkit --> pkg_fs_local
  pkg_agent_loop_testkit --> pkg_llm
  pkg_agent_loop_testkit --> pkg_session
  pkg_agent_loop_testkit --> pkg_session_data
  pkg_agent_loop_testkit --> pkg_session_persistence
  pkg_agent_loop_testkit --> pkg_session_projection
  pkg_agent_loop_testkit --> pkg_session_store
  pkg_agent_loop_testkit --> pkg_system_prompt
  pkg_agent_loop_testkit --> pkg_tools
  pkg_agent_loop_testkit --> pkg_working_directory
  pkg_agent_loop_testkit --> pkg_working_directory_context
  pkg_subagent --> pkg_agent
  pkg_subagent --> pkg_agent_preset_registry
  pkg_subagent --> pkg_attachment
  pkg_subagent --> pkg_llm
  pkg_subagent --> pkg_permission_presets
  pkg_subagent --> pkg_sandbox
  pkg_subagent --> pkg_sandbox_policy
  pkg_subagent --> pkg_scope
  pkg_subagent --> pkg_session
  pkg_subagent --> pkg_session_persistence
  pkg_subagent --> pkg_session_projection
  pkg_subagent --> pkg_session_query
  pkg_subagent --> pkg_system_prompt
  pkg_subagent --> pkg_tools
  pkg_subagent --> pkg_typert_protocol
  pkg_subagent --> pkg_user_approval
  pkg_subagent --> pkg_util_time
  pkg_subagent --> pkg_working_directory
  pkg_subagent --> pkg_workspace
  pkg_spill_policy --> pkg_attachment
  pkg_spill_policy --> pkg_fs
  pkg_spill_policy --> pkg_llm
  pkg_spill_policy --> pkg_output_retention
  pkg_spill_policy --> pkg_session
  pkg_spill_policy --> pkg_spill
  pkg_spill_policy --> pkg_token_meter
  pkg_spill_policy --> pkg_tools
  pkg_session_query_sqlite --> pkg_session
  pkg_session_query_sqlite --> pkg_session_persistence
  pkg_session_query_sqlite --> pkg_session_query
  pkg_tool_session_list --> pkg_session
  pkg_tool_session_list --> pkg_session_projection
  pkg_tool_session_list --> pkg_session_query
  pkg_tool_session_list --> pkg_session_title
  pkg_tool_session_list --> pkg_tools
  pkg_tool_session_list --> pkg_workspace
  pkg_acp --> pkg_agent
  pkg_acp --> pkg_attachment
  pkg_acp --> pkg_llm
  pkg_acp --> pkg_mcp_client
  pkg_acp --> pkg_session
  pkg_acp --> pkg_session_persistence
  pkg_acp --> pkg_token_meter
  pkg_acp --> pkg_user_approval
  pkg_plugin_manager --> pkg_error
  pkg_plugin_manager --> pkg_hmr
  pkg_plugin_manager --> pkg_host_plugin_inventory
  pkg_plugin_manager --> pkg_llm
  pkg_plugin_manager --> pkg_sandbox
  pkg_plugin_manager --> pkg_sandbox_policy
  pkg_plugin_manager --> pkg_subprocess
  pkg_plugin_manager --> pkg_tools
  pkg_plugin_manager --> pkg_typert_protocol
  pkg_plugin_manager --> pkg_user_approval
  pkg_compaction_tool_result_pruner --> pkg_compaction
  pkg_compaction_tool_result_pruner --> pkg_llm
  pkg_compaction_tool_result_pruner --> pkg_session
  pkg_compaction_tool_result_pruner --> pkg_token_meter
  pkg_client_ui_sidechat --> pkg_agent
  pkg_client_ui_sidechat --> pkg_session
  pkg_client_ui_sidechat --> pkg_session_query
  pkg_client_ui_sidechat --> pkg_session_store
  pkg_experimental_browser_use_runtime --> pkg_agent
  pkg_experimental_browser_use_runtime --> pkg_browser_use
  pkg_experimental_browser_use_runtime --> pkg_error
  pkg_experimental_browser_use_runtime --> pkg_mcp_client
  pkg_experimental_browser_use_runtime --> pkg_scope
  pkg_experimental_browser_use_runtime --> pkg_system_prompt
  pkg_experimental_browser_use_runtime --> pkg_tools
  pkg_experimental_browser_use_runtime --> pkg_working_directory
  pkg_experimental_claude_code_mods --> pkg_agent
  pkg_experimental_claude_code_mods --> pkg_commands
  pkg_experimental_claude_code_mods --> pkg_error
  pkg_experimental_claude_code_mods --> pkg_fs
  pkg_experimental_claude_code_mods --> pkg_llm
  pkg_experimental_claude_code_mods --> pkg_scope
  pkg_experimental_claude_code_mods --> pkg_session
  pkg_experimental_claude_code_mods --> pkg_storage_domain
  pkg_experimental_claude_code_mods --> pkg_subprocess
  pkg_experimental_claude_code_mods --> pkg_token_meter
  pkg_experimental_claude_code_mods --> pkg_tools
  pkg_experimental_claude_code_mods --> pkg_typert_protocol
  pkg_experimental_claude_code_mods --> pkg_user_questions
  pkg_experimental_claude_code_mods --> pkg_working_directory
  pkg_experimental_forge_github --> pkg_experimental_forge
  pkg_experimental_forge_github --> pkg_experimental_forge_session
  pkg_experimental_forge_github --> pkg_settings
  pkg_experimental_forge_github --> pkg_subprocess
  pkg_experimental_worktree --> pkg_agent
  pkg_experimental_worktree --> pkg_error
  pkg_experimental_worktree --> pkg_fs
  pkg_experimental_worktree --> pkg_sandbox
  pkg_experimental_worktree --> pkg_sandbox_policy
  pkg_experimental_worktree --> pkg_session
  pkg_experimental_worktree --> pkg_session_projection
  pkg_experimental_worktree --> pkg_session_query
  pkg_experimental_worktree --> pkg_session_store
  pkg_experimental_worktree --> pkg_settings
  pkg_experimental_worktree --> pkg_subprocess
  pkg_experimental_worktree --> pkg_working_directory
  pkg_experimental_worktree --> pkg_workspace
  pkg_forge_gitlab --> pkg_experimental_forge
  pkg_forge_gitlab --> pkg_experimental_forge_session
  pkg_forge_gitlab --> pkg_settings
  pkg_forge_gitlab --> pkg_subprocess
  pkg_im_connector --> pkg_authorization
  pkg_im_connector --> pkg_credentials
  pkg_im_connector --> pkg_im
  pkg_im_connector --> pkg_storage_domain
  pkg_im_session_commands --> pkg_agent
  pkg_im_session_commands --> pkg_commands
  pkg_im_session_commands --> pkg_im
  pkg_im_session_commands --> pkg_session
  pkg_im_session_commands --> pkg_storage_domain
  pkg_tool_session_query --> pkg_agent
  pkg_tool_session_query --> pkg_llm
  pkg_tool_session_query --> pkg_session
  pkg_tool_session_query --> pkg_session_query
  pkg_tool_session_query --> pkg_system_prompt
  pkg_tool_session_query --> pkg_timeout
  pkg_tool_session_query --> pkg_tools
  pkg_webhook_github --> pkg_credentials
  pkg_webhook_github --> pkg_host_webserver
  pkg_webhook_github --> pkg_session
  pkg_webhook_github --> pkg_webhook
  pkg_mcp_manager --> pkg_credentials
  pkg_mcp_manager --> pkg_mcp_client
  pkg_mcp_manager --> pkg_tools
  pkg_mcp_manager --> pkg_typert_protocol
  pkg_mcp_manager --> pkg_util_values
  pkg_goal_round_driver --> pkg_agent
  pkg_goal_round_driver --> pkg_goal
  pkg_goal_round_driver --> pkg_llm
  pkg_goal_round_driver --> pkg_session
  pkg_goal_round_driver --> pkg_subagent
  pkg_subagent_acp --> pkg_agent
  pkg_subagent_acp --> pkg_llm
  pkg_subagent_acp --> pkg_session
  pkg_subagent_acp --> pkg_subagent
  pkg_subagent_acp --> pkg_subprocess
  pkg_subagent_acp --> pkg_timeout
  pkg_subagent_claude_code --> pkg_llm
  pkg_subagent_claude_code --> pkg_session
  pkg_subagent_claude_code --> pkg_subagent
  pkg_subagent_claude_code --> pkg_subprocess
  pkg_subagent_claude_code --> pkg_timeout
  pkg_subagent_codex --> pkg_error
  pkg_subagent_codex --> pkg_llm
  pkg_subagent_codex --> pkg_session
  pkg_subagent_codex --> pkg_subagent
  pkg_subagent_codex --> pkg_subprocess
  pkg_subagent_codex --> pkg_timeout
  pkg_subagent_fork_in_process --> pkg_subagent
  pkg_subagent_spawn_in_process --> pkg_subagent
  pkg_tool_subagent --> pkg_agent
  pkg_tool_subagent --> pkg_agent_preset_registry
  pkg_tool_subagent --> pkg_llm
  pkg_tool_subagent --> pkg_session
  pkg_tool_subagent --> pkg_subagent
  pkg_tool_subagent --> pkg_system_prompt
  pkg_tool_subagent --> pkg_tools
  pkg_api_session_controller --> pkg_agent
  pkg_api_session_controller --> pkg_agent_default_model
  pkg_api_session_controller --> pkg_agent_preset_registry
  pkg_api_session_controller --> pkg_api_gateway
  pkg_api_session_controller --> pkg_attachment
  pkg_api_session_controller --> pkg_client_connection
  pkg_api_session_controller --> pkg_client_file_upload
  pkg_api_session_controller --> pkg_commands
  pkg_api_session_controller --> pkg_fs
  pkg_api_session_controller --> pkg_llm
  pkg_api_session_controller --> pkg_scope
  pkg_api_session_controller --> pkg_session
  pkg_api_session_controller --> pkg_session_persistence
  pkg_api_session_controller --> pkg_session_projection
  pkg_api_session_controller --> pkg_session_query
  pkg_api_session_controller --> pkg_session_title
  pkg_api_session_controller --> pkg_skill
  pkg_api_session_controller --> pkg_subagent
  pkg_api_session_controller --> pkg_typert_protocol
  pkg_api_session_controller --> pkg_typert_registry
  pkg_api_session_controller --> pkg_util_time
  pkg_api_session_controller --> pkg_util_values
  pkg_api_session_controller --> pkg_util_workspace_path
  pkg_api_session_controller --> pkg_working_directory
  pkg_api_session_controller --> pkg_workspace
  pkg_plugin_market --> pkg_error
  pkg_plugin_market --> pkg_plugin_manager
  pkg_plugin_market --> pkg_settings
  pkg_plugin_market --> pkg_subprocess
  pkg_plugin_market --> pkg_tools
  pkg_plugin_market --> pkg_typert_protocol
  pkg_headless --> pkg_agent
  pkg_headless --> pkg_agent_default_model
  pkg_headless --> pkg_fs
  pkg_headless --> pkg_llm
  pkg_headless --> pkg_permission_presets
  pkg_headless --> pkg_sandbox_policy
  pkg_headless --> pkg_session
  pkg_headless --> pkg_session_query
  pkg_headless --> pkg_subagent
  pkg_headless --> pkg_user_approval
  pkg_compaction_basic --> pkg_agent
  pkg_compaction_basic --> pkg_commands
  pkg_compaction_basic --> pkg_compaction
  pkg_compaction_basic --> pkg_compaction_tool_result_pruner
  pkg_compaction_basic --> pkg_llm
  pkg_compaction_basic --> pkg_session
  pkg_compaction_basic --> pkg_session_projection
  pkg_compaction_basic --> pkg_token_meter
  pkg_session_reference --> pkg_agent
  pkg_session_reference --> pkg_compaction
  pkg_session_reference --> pkg_llm
  pkg_session_reference --> pkg_output_retention
  pkg_session_reference --> pkg_session
  pkg_session_reference --> pkg_session_projection
  pkg_session_reference --> pkg_session_query
  pkg_session_reference --> pkg_session_title
  pkg_session_reference --> pkg_spill
  pkg_session_reference --> pkg_subagent
  pkg_session_reference --> pkg_system_prompt
  pkg_session_reference --> pkg_typert_protocol
  pkg_tool_document --> pkg_agent
  pkg_tool_document --> pkg_attachment
  pkg_tool_document --> pkg_error
  pkg_tool_document --> pkg_fs
  pkg_tool_document --> pkg_llm
  pkg_tool_document --> pkg_office_kit
  pkg_tool_document --> pkg_skill
  pkg_tool_document --> pkg_subagent
  pkg_tool_document --> pkg_tools
  pkg_tool_document --> pkg_working_directory
  pkg_client_ui_connectors --> pkg_credentials
  pkg_client_ui_connectors --> pkg_mcp_manager
  pkg_client_ui_im_connector --> pkg_im_connector
  pkg_experimental_client_ui_forge --> pkg_experimental_forge
  pkg_experimental_client_ui_forge --> pkg_experimental_worktree
  pkg_experimental_client_ui_forge --> pkg_fs
  pkg_experimental_client_ui_forge --> pkg_session_store
  pkg_experimental_client_ui_forge --> pkg_timeout
  pkg_experimental_subagent_oar --> pkg_error
  pkg_experimental_subagent_oar --> pkg_llm
  pkg_experimental_subagent_oar --> pkg_session
  pkg_experimental_subagent_oar --> pkg_subagent
  pkg_experimental_subagent_oar --> pkg_subprocess
  pkg_experimental_tool_subagent_oar --> pkg_subagent
  pkg_experimental_tool_subagent_oar --> pkg_tools
  pkg_experimental_tool_worktree --> pkg_experimental_worktree
  pkg_experimental_tool_worktree --> pkg_tools
  pkg_hooks_claude_code --> pkg_agent
  pkg_hooks_claude_code --> pkg_hook_protocol
  pkg_hooks_claude_code --> pkg_llm
  pkg_hooks_claude_code --> pkg_session
  pkg_hooks_claude_code --> pkg_subagent
  pkg_hooks_claude_code --> pkg_tools
  pkg_hooks_claude_code --> pkg_working_directory
  pkg_im_connector_lark --> pkg_im_connector
  pkg_im_connector_qq --> pkg_im_connector
  pkg_tool_ralph --> pkg_agent
  pkg_tool_ralph --> pkg_error
  pkg_tool_ralph --> pkg_llm
  pkg_tool_ralph --> pkg_subagent
  pkg_tool_ralph --> pkg_system_prompt
  pkg_tool_ralph --> pkg_tools
  pkg_tool_ralph --> pkg_workflow
  pkg_creation_recommendations --> pkg_llm
  pkg_creation_recommendations --> pkg_plugin_manager
  pkg_creation_recommendations --> pkg_session
  pkg_creation_recommendations --> pkg_skill
  pkg_creation_recommendations --> pkg_tools
  pkg_plugin_recommendations --> pkg_app_boot
  pkg_plugin_recommendations --> pkg_llm
  pkg_plugin_recommendations --> pkg_plugin_manager
  pkg_plugin_recommendations --> pkg_skill
  pkg_plugin_recommendations --> pkg_typert_protocol
  pkg_sdk_protocol --> pkg_commands
  pkg_sdk_protocol --> pkg_llm
  pkg_sdk_protocol --> pkg_session
  pkg_sdk_protocol --> pkg_subagent
  pkg_sdk_protocol --> pkg_user_questions
  pkg_agent_team --> pkg_agent
  pkg_agent_team --> pkg_llm
  pkg_agent_team --> pkg_session
  pkg_agent_team --> pkg_session_persistence
  pkg_agent_team --> pkg_session_projection
  pkg_agent_team --> pkg_subagent
  pkg_agent_team --> pkg_typert_protocol
  pkg_workflow_ptc --> pkg_agent
  pkg_workflow_ptc --> pkg_llm
  pkg_workflow_ptc --> pkg_ptc_runtime
  pkg_workflow_ptc --> pkg_sandbox
  pkg_workflow_ptc --> pkg_sandbox_policy
  pkg_workflow_ptc --> pkg_session
  pkg_workflow_ptc --> pkg_subagent
  pkg_workflow_ptc --> pkg_tools
  pkg_workflow_ptc --> pkg_workflow
  pkg_workflow_ptc --> pkg_working_directory
  pkg_tool_subagent_control --> pkg_agent
  pkg_tool_subagent_control --> pkg_agent_team
  pkg_tool_subagent_control --> pkg_llm
  pkg_tool_subagent_control --> pkg_session
  pkg_tool_subagent_control --> pkg_subagent
  pkg_tool_subagent_control --> pkg_system_prompt
  pkg_tool_subagent_control --> pkg_tools
  pkg_schedule --> pkg_agent
  pkg_schedule --> pkg_api_session_controller
  pkg_schedule --> pkg_error
  pkg_schedule --> pkg_llm
  pkg_schedule --> pkg_session
  pkg_schedule --> pkg_session_persistence
  pkg_schedule --> pkg_session_projection
  pkg_schedule --> pkg_storage_domain
  pkg_schedule --> pkg_subagent
  pkg_schedule --> pkg_tools
  pkg_schedule --> pkg_typert_protocol
  pkg_schedule --> pkg_util_time
  pkg_schedule --> pkg_workspace
  pkg_sdk_client --> pkg_error
  pkg_sdk_client --> pkg_llm
  pkg_sdk_client --> pkg_sdk_protocol
  pkg_sdk_client --> pkg_session
  pkg_tool_session_control --> pkg_api_session_controller
  pkg_tool_session_control --> pkg_brand
  pkg_tool_session_control --> pkg_error
  pkg_tool_session_control --> pkg_llm
  pkg_tool_session_control --> pkg_session
  pkg_tool_session_control --> pkg_subagent
  pkg_tool_session_control --> pkg_tools
  pkg_tool_session_control --> pkg_workspace
  pkg_tool_agent_team --> pkg_agent
  pkg_tool_agent_team --> pkg_agent_team
  pkg_tool_agent_team --> pkg_session
  pkg_tool_agent_team --> pkg_subagent
  pkg_tool_agent_team --> pkg_system_prompt
  pkg_tool_agent_team --> pkg_tools
  pkg_client_test_runtime --> pkg_api_gateway
  pkg_client_test_runtime --> pkg_api_session_controller
  pkg_client_test_runtime --> pkg_api_workspace_controller
  pkg_client_test_runtime --> pkg_attachment
  pkg_client_test_runtime --> pkg_client_connection
  pkg_client_test_runtime --> pkg_client_hmr
  pkg_client_test_runtime --> pkg_client_modules
  pkg_client_test_runtime --> pkg_client_store
  pkg_client_test_runtime --> pkg_client_ui_chat
  pkg_client_test_runtime --> pkg_client_ui_context_menu
  pkg_client_test_runtime --> pkg_client_ui_conversation
  pkg_client_test_runtime --> pkg_client_ui_renderer
  pkg_client_test_runtime --> pkg_client_ui_session
  pkg_client_test_runtime --> pkg_client_ui_session_status
  pkg_client_test_runtime --> pkg_client_ui_settings
  pkg_client_test_runtime --> pkg_client_ui_slots
  pkg_client_test_runtime --> pkg_client_web
  pkg_client_test_runtime --> pkg_remote_mock
  pkg_client_test_runtime --> pkg_session
  pkg_client_test_runtime --> pkg_subagent
  pkg_client_test_runtime --> pkg_typert_protocol
  pkg_subagent_dsh_sdk --> pkg_agent
  pkg_subagent_dsh_sdk --> pkg_llm
  pkg_subagent_dsh_sdk --> pkg_sdk_client
  pkg_subagent_dsh_sdk --> pkg_session
  pkg_subagent_dsh_sdk --> pkg_subagent
  pkg_subagent_dsh_sdk --> pkg_subprocess
  pkg_tool_schedule --> pkg_llm
  pkg_tool_schedule --> pkg_schedule
  pkg_tool_schedule --> pkg_subagent
  pkg_tool_schedule --> pkg_system_prompt
  pkg_tool_schedule --> pkg_tools
  pkg_sdk_jsonrpc_server --> pkg_agent
  pkg_sdk_jsonrpc_server --> pkg_agent_preset_registry
  pkg_sdk_jsonrpc_server --> pkg_attachment
  pkg_sdk_jsonrpc_server --> pkg_commands
  pkg_sdk_jsonrpc_server --> pkg_deepseek_auth
  pkg_sdk_jsonrpc_server --> pkg_goal
  pkg_sdk_jsonrpc_server --> pkg_llm
  pkg_sdk_jsonrpc_server --> pkg_llm_deepseek_api_key
  pkg_sdk_jsonrpc_server --> pkg_mcp_manager
  pkg_sdk_jsonrpc_server --> pkg_permission_presets
  pkg_sdk_jsonrpc_server --> pkg_schedule
  pkg_sdk_jsonrpc_server --> pkg_scope
  pkg_sdk_jsonrpc_server --> pkg_sdk_protocol
  pkg_sdk_jsonrpc_server --> pkg_session
  pkg_sdk_jsonrpc_server --> pkg_subagent
  pkg_sdk_jsonrpc_server --> pkg_user_approval
  pkg_sdk_jsonrpc_server --> pkg_user_questions
  pkg_sdk_jsonrpc_server --> pkg_util_time
  pkg_sdk_jsonrpc_server --> pkg_working_directory
```

<!-- BEGIN GENERATED module-graph:packages -->
| `package` | `group` | `peerDependencies` |
| --- | --- | --- |
| [`brand`](../packages/util/brand) | `util` | — |
| [`chunked-list`](../packages/util/chunked-list) | `util` | — |
| [`deque`](../packages/util/deque) | `util` | — |
| [`error`](../packages/util/error) | `util` | — |
| [`home-paths`](../packages/util/home-paths) | `util` | — |
| [`http-proxy`](../packages/util/http-proxy) | `util` | — |
| [`launch-environment`](../packages/util/launch-environment) | `util` | — |
| [`lazy-require`](../packages/util/lazy-require) | `util` | — |
| [`native-command`](../packages/util/native-command) | `util` | — |
| [`official-bundles`](../packages/util/official-bundles) | `util` | — |
| [`output-retention`](../packages/util/output-retention) | `util` | — |
| [`package-manifest`](../packages/util/package-manifest) | `util` | — |
| [`plugin-detail`](../packages/util/plugin-detail) | `util` | — |
| [`plugin-market-index`](../packages/util/plugin-market-index) | `util` | — |
| [`timeout`](../packages/util/timeout) | `util` | — |
| [`util-code-language`](../packages/util/code-language) | `util` | — |
| [`util-crypto`](../packages/util/crypto) | `util` | — |
| [`util-file-drag`](../packages/util/file-drag) | `util` | — |
| [`util-text-search`](../packages/util/text-search) | `util` | — |
| [`util-time`](../packages/util/time) | `util` | — |
| [`util-values`](../packages/util/values) | `util` | — |
| [`util-workspace-path`](../packages/util/workspace-path) | `util` | — |
| [`deepseek-llm-api-extensions`](../packages/llm/deepseek-llm-api-extensions) | `llm` | — |
| [`scope`](../packages/core/scope) | `core` | — |
| [`fs-patch`](../packages/fs/fs-patch) | `fs` | — |
| [`api-gateway`](../packages/api/gateway) | `api` | — |
| [`api-job-controller`](../packages/api/job-controller) | `api` | — |
| [`api-remote-access`](../packages/api/remote-access) | `api` | — |
| [`cmdline`](../packages/boot/cmdline) | `boot` | — |
| [`browser-use`](../packages/browser-use/browser-use) | `browser-use` | — |
| [`acp-app`](../packages/bundle/acp-app) | `bundle` | — |
| [`base`](../packages/bundle/base) | `bundle` | — |
| [`sdk-app`](../packages/bundle/sdk-app) | `bundle` | — |
| [`sdk-minimal`](../packages/bundle/sdk-minimal) | `bundle` | — |
| [`sdk-preset`](../packages/bundle/sdk-preset) | `bundle` | — |
| [`client-config`](../packages/client/config) | `client` | — |
| [`client-file-upload`](../packages/client/file-upload) | `client` | — |
| [`client-hmr`](../packages/client/hmr) | `client` | — |
| [`client-locale`](../packages/client/locale) | `client` | — |
| [`client-modules`](../packages/client/modules) | `client` | — |
| [`client-product-analytics`](../packages/client/product-analytics) | `client` | — |
| [`client-resources`](../packages/client/resources) | `client` | — |
| [`client-script-realm`](../packages/client/script-realm) | `client` | — |
| [`client-script-realm-iframe`](../packages/client/script-realm-iframe) | `client` | — |
| [`client-shortcuts`](../packages/client/shortcuts) | `client` | — |
| [`client-store`](../packages/client/store) | `client` | — |
| [`client-ui-account-notifications`](../packages/client/ui-account-notifications) | `client` | — |
| [`client-ui-action-cards`](../packages/client/ui-action-cards) | `client` | — |
| [`client-ui-agent-preset`](../packages/client/ui-agent-preset) | `client` | — |
| [`client-ui-agent-team`](../packages/client/ui-agent-team) | `client` | — |
| [`client-ui-approval`](../packages/client/ui-approval) | `client` | — |
| [`client-ui-attachment`](../packages/client/ui-attachment) | `client` | — |
| [`client-ui-brand-official`](../packages/client/ui-brand-official) | `client` | — |
| [`client-ui-chat`](../packages/client/ui-chat) | `client` | — |
| [`client-ui-commands`](../packages/client/ui-commands) | `client` | — |
| [`client-ui-connector-account`](../packages/client/ui-connector-account) | `client` | — |
| [`client-ui-context-menu`](../packages/client/ui-context-menu) | `client` | — |
| [`client-ui-conversation`](../packages/client/ui-conversation) | `client` | — |
| [`client-ui-creation-recommendations`](../packages/client/ui-creation-recommendations) | `client` | — |
| [`client-ui-deliverables`](../packages/client/ui-deliverables) | `client` | — |
| [`client-ui-device-info`](../packages/client/ui-device-info) | `client` | — |
| [`client-ui-directory-picker-browse`](../packages/client/ui-directory-picker-browse) | `client` | — |
| [`client-ui-directory-picker-native`](../packages/client/ui-directory-picker-native) | `client` | — |
| [`client-ui-dockkit`](../packages/client/ui-dockkit) | `client` | — |
| [`client-ui-entry-customization`](../packages/client/ui-entry-customization) | `client` | — |
| [`client-ui-file-actions`](../packages/client/ui-file-actions) | `client` | — |
| [`client-ui-file-drag`](../packages/client/ui-file-drag) | `client` | — |
| [`client-ui-goal`](../packages/client/ui-goal) | `client` | — |
| [`client-ui-input-trigger`](../packages/client/ui-input-trigger) | `client` | — |
| [`client-ui-jobs`](../packages/client/ui-jobs) | `client` | — |
| [`client-ui-layout`](../packages/client/ui-layout) | `client` | — |
| [`client-ui-message-feedback`](../packages/client/ui-message-feedback) | `client` | — |
| [`client-ui-model-selection`](../packages/client/ui-model-selection) | `client` | — |
| [`client-ui-open-in-app`](../packages/client/ui-open-in-app) | `client` | — |
| [`client-ui-permission-presets`](../packages/client/ui-permission-presets) | `client` | — |
| [`client-ui-plan`](../packages/client/ui-plan) | `client` | — |
| [`client-ui-plugin-manager`](../packages/client/ui-plugin-manager) | `client` | — |
| [`client-ui-plugin-market`](../packages/client/ui-plugin-market) | `client` | — |
| [`client-ui-plugin-recommendations`](../packages/client/ui-plugin-recommendations) | `client` | — |
| [`client-ui-primitives`](../packages/client/ui-primitives) | `client` | — |
| [`client-ui-react`](../packages/client/ui-react) | `client` | — |
| [`client-ui-reference`](../packages/client/ui-reference) | `client` | — |
| [`client-ui-renderer`](../packages/client/ui-renderer) | `client` | — |
| [`client-ui-responsive`](../packages/client/ui-responsive) | `client` | — |
| [`client-ui-schedule`](../packages/client/ui-schedule) | `client` | — |
| [`client-ui-secret-mask`](../packages/client/ui-secret-mask) | `client` | — |
| [`client-ui-session`](../packages/client/ui-session) | `client` | — |
| [`client-ui-session-panel`](../packages/client/ui-session-panel) | `client` | — |
| [`client-ui-session-status`](../packages/client/ui-session-status) | `client` | — |
| [`client-ui-settings`](../packages/client/ui-settings) | `client` | — |
| [`client-ui-settings-account`](../packages/client/ui-settings-account) | `client` | — |
| [`client-ui-settings-agent-loop`](../packages/client/ui-settings-agent-loop) | `client` | — |
| [`client-ui-settings-general`](../packages/client/ui-settings-general) | `client` | — |
| [`client-ui-settings-models`](../packages/client/ui-settings-models) | `client` | — |
| [`client-ui-settings-session-log`](../packages/client/ui-settings-session-log) | `client` | — |
| [`client-ui-settings-shell`](../packages/client/ui-settings-shell) | `client` | — |
| [`client-ui-settings-subagent`](../packages/client/ui-settings-subagent) | `client` | — |
| [`client-ui-settings-web-search`](../packages/client/ui-settings-web-search) | `client` | — |
| [`client-ui-shortcuts`](../packages/client/ui-shortcuts) | `client` | — |
| [`client-ui-sidebar`](../packages/client/ui-sidebar) | `client` | — |
| [`client-ui-sidebar-browser`](../packages/client/ui-sidebar-browser) | `client` | — |
| [`client-ui-sidebar-documentpreview`](../packages/client/ui-sidebar-documentpreview) | `client` | — |
| [`client-ui-sidebar-files`](../packages/client/ui-sidebar-files) | `client` | — |
| [`client-ui-sidebar-right`](../packages/client/ui-sidebar-right) | `client` | — |
| [`client-ui-sidebar-terminal`](../packages/client/ui-sidebar-terminal) | `client` | — |
| [`client-ui-skill`](../packages/client/ui-skill) | `client` | — |
| [`client-ui-slots`](../packages/client/ui-slots) | `client` | — |
| [`client-ui-subagent`](../packages/client/ui-subagent) | `client` | — |
| [`client-ui-theme`](../packages/client/ui-theme) | `client` | — |
| [`client-ui-tool`](../packages/client/ui-tool) | `client` | — |
| [`client-ui-trajectory`](../packages/client/ui-trajectory) | `client` | — |
| [`client-ui-user-questions`](../packages/client/ui-user-questions) | `client` | — |
| [`client-ui-workflow-run`](../packages/client/ui-workflow-run) | `client` | — |
| [`client-ui-workspace`](../packages/client/ui-workspace) | `client` | — |
| [`client-web`](../packages/client/web) | `client` | — |
| [`computer-use`](../packages/computer-use/computer-use) | `computer-use` | — |
| [`linear`](../packages/connector/linear) | `connector` | — |
| [`notion`](../packages/connector/notion) | `connector` | — |
| [`tencent-docs`](../packages/connector/tencent-docs) | `connector` | — |
| [`office-kit`](../packages/document/office-kit) | `document` | — |
| [`client-ui-office-frame-forwarding`](../packages/experimental/client-ui-office-frame-forwarding) | `experimental` | — |
| [`client-ui-read-aloud`](../packages/experimental/client-ui-read-aloud) | `experimental` | — |
| [`client-ui-slot-inspector`](../packages/experimental/client-ui-slot-inspector) | `experimental` | — |
| [`experimental-badge-skill-bundle`](../packages/experimental/badge-skill-bundle) | `experimental` | — |
| [`experimental-client-ui-claude-code-mods`](../packages/experimental/client-ui-claude-code-mods) | `experimental` | — |
| [`experimental-client-ui-stats`](../packages/experimental/client-ui-stats) | `experimental` | — |
| [`experimental-client-ui-voice-input`](../packages/experimental/client-ui-voice-input) | `experimental` | — |
| [`experimental-cot-translation-bundle`](../packages/experimental/cot-translation-bundle) | `experimental` | — |
| [`experimental-forge`](../packages/experimental/forge) | `experimental` | — |
| [`experimental-forge-bundle`](../packages/experimental/forge-bundle) | `experimental` | — |
| [`experimental-inspector-profile`](../packages/experimental/inspector-profile) | `experimental` | — |
| [`experimental-liveshare-protocol`](../packages/experimental/liveshare-protocol) | `experimental` | — |
| [`experimental-plugin-market-bundle`](../packages/experimental/plugin-market-bundle) | `experimental` | — |
| [`experimental-ralph-bundle`](../packages/experimental/ralph-bundle) | `experimental` | — |
| [`experimental-session-inspector`](../packages/experimental/session-inspector) | `experimental` | — |
| [`experimental-session-search`](../packages/experimental/session-search) | `experimental` | — |
| [`experimental-session-titles-bundle`](../packages/experimental/session-titles-bundle) | `experimental` | — |
| [`experimental-terminal-bundle`](../packages/experimental/terminal-bundle) | `experimental` | — |
| [`experimental-voice-input-bundle`](../packages/experimental/voice-input-bundle) | `experimental` | — |
| [`experimental-webworker-packer`](../packages/experimental/webworker-packer) | `experimental` | — |
| [`im-bundle`](../packages/experimental/im-bundle) | `experimental` | — |
| [`office-frame-forwarding-bundle`](../packages/experimental/office-frame-forwarding-bundle) | `experimental` | — |
| [`read-aloud-bundle`](../packages/experimental/read-aloud-bundle) | `experimental` | — |
| [`session-auto-resume`](../packages/experimental/session-auto-resume) | `experimental` | — |
| [`client-ui-cordis`](../packages/extensions/ui-cordis) | `extensions` | — |
| [`cordis-client-runner`](../packages/extensions/cordis-client-runner) | `extensions` | — |
| [`host-directory-picker`](../packages/host/directory-picker) | `host` | — |
| [`host-directory-picker-browse`](../packages/host/directory-picker-browse) | `host` | — |
| [`host-directory-picker-native`](../packages/host/directory-picker-native) | `host` | — |
| [`host-open-in-app`](../packages/host/open-in-app) | `host` | — |
| [`host-webserver`](../packages/host/webserver) | `host` | — |
| [`mcp-account`](../packages/mcp/mcp-account) | `mcp` | — |
| [`message-quotes`](../packages/session/message-quotes) | `session` | — |
| [`session-format`](../packages/session/session-format) | `session` | — |
| [`session-format-v0-to-v1`](../packages/session/session-format-v0-to-v1) | `session` | — |
| [`session-format-v1-to-v2`](../packages/session/session-format-v1-to-v2) | `session` | — |
| [`session-format-v2-to-v3`](../packages/session/session-format-v2-to-v3) | `session` | — |
| [`session-format-v3-to-v4`](../packages/session/session-format-v3-to-v4) | `session` | — |
| [`frame-forwarding`](../packages/shared-texture/frame-forwarding) | `shared-texture` | — |
| [`shared-texture`](../packages/shared-texture/shared-texture) | `shared-texture` | — |
| [`ssh-helper-runtime`](../packages/ssh/ssh-helper-runtime) | `ssh` | — |
| [`storage`](../packages/storage/storage) | `storage` | — |
| [`host-environment`](../packages/telemetry/host-environment) | `telemetry` | — |
| [`llm-mock-server`](../packages/test-support/llm-mock-server) | `test-support` | — |
| [`typert-generator`](../packages/typert/generator) | `typert` | — |
| [`typert-registry`](../packages/typert/registry) | `typert` | — |
| [`atomic-write`](../packages/util/atomic-write) | `util` | [`error`](../packages/util/error) |
| [`llm`](../packages/llm/llm) | `llm` | [`error`](../packages/util/error) |
| [`web`](../packages/web/web) | `web` | [`error`](../packages/util/error) |
| [`api-remotes`](../packages/api/remotes) | `api` | [`scope`](../packages/core/scope) |
| [`api-workspace-files`](../packages/api/workspace-files) | `api` | [`native-command`](../packages/util/native-command) |
| [`attachment`](../packages/attachment/attachment) | `attachment` | [`error`](../packages/util/error) |
| [`app-boot`](../packages/boot/app-boot) | `boot` | [`home-paths`](../packages/util/home-paths), [`launch-environment`](../packages/util/launch-environment) |
| [`client-connection`](../packages/client/connection) | `client` | [`scope`](../packages/core/scope) |
| [`app-cast`](../packages/computer-use/app-cast) | `computer-use` | [`error`](../packages/util/error) |
| [`cua-animations`](../packages/computer-use/cua-animations) | `computer-use` | [`error`](../packages/util/error) |
| [`credentials`](../packages/credentials/credentials) | `credentials` | [`launch-environment`](../packages/util/launch-environment) |
| [`client-ui-exec-host`](../packages/experimental/client-ui-exec-host) | `experimental` | [`error`](../packages/util/error) |
| [`experimental-computer-use-cua-driver-mcp`](../packages/experimental/computer-use-cua-driver-mcp) | `experimental` | [`computer-use`](../packages/computer-use/computer-use) |
| [`experimental-inspector`](../packages/experimental/inspector) | `experimental` | [`error`](../packages/util/error) |
| [`device-hub`](../packages/host/device-hub) | `host` | [`error`](../packages/util/error) |
| [`host-directory-picker-auto`](../packages/host/directory-picker-auto) | `host` | [`host-webserver`](../packages/host/webserver) |
| [`anonymous-user-id`](../packages/identity/anonymous-user-id) | `identity` | [`brand`](../packages/util/brand), [`home-paths`](../packages/util/home-paths) |
| [`storage-domain`](../packages/storage/storage-domain) | `storage` | [`storage`](../packages/storage/storage) |
| [`storage-json`](../packages/storage/storage-json) | `storage` | [`storage`](../packages/storage/storage) |
| [`storage-sqlite`](../packages/storage/storage-sqlite) | `storage` | [`storage`](../packages/storage/storage) |
| [`subprocess`](../packages/subprocess/subprocess) | `subprocess` | [`error`](../packages/util/error), [`http-proxy`](../packages/util/http-proxy) |
| [`win32-process`](../packages/subprocess/win32-process) | `subprocess` | [`error`](../packages/util/error) |
| [`typert-loader`](../packages/typert/loader) | `typert` | [`typert-registry`](../packages/typert/registry) |
| [`typert-protocol`](../packages/typert/protocol) | `typert` | [`error`](../packages/util/error) |
| [`util-ripgrep`](../packages/util/ripgrep) | `util` | [`subprocess`](../packages/subprocess/subprocess) |
| [`session`](../packages/core/session) | `core` | [`llm`](../packages/llm/llm) |
| [`skill`](../packages/skill/skill) | `skill` | [`error`](../packages/util/error), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope) |
| [`web-fetch-http`](../packages/web/web-fetch-http) | `web` | [`timeout`](../packages/util/timeout), [`web`](../packages/web/web) |
| [`api-terminal-controller`](../packages/api/terminal-controller) | `api` | [`subprocess`](../packages/subprocess/subprocess) |
| [`attachment-local`](../packages/attachment/attachment-local) | `attachment` | [`attachment`](../packages/attachment/attachment), [`home-paths`](../packages/util/home-paths) |
| [`hmr`](../packages/boot/hmr) | `boot` | [`app-boot`](../packages/boot/app-boot), [`cmdline`](../packages/boot/cmdline) |
| [`remote-config`](../packages/boot/remote-config) | `boot` | [`storage-domain`](../packages/storage/storage-domain) |
| [`client-remote-connection`](../packages/client/remote-connection) | `client` | [`credentials`](../packages/credentials/credentials), [`device-hub`](../packages/host/device-hub), [`error`](../packages/util/error), [`host-webserver`](../packages/host/webserver) |
| [`cua-mcp`](../packages/computer-use/cua-mcp) | `computer-use` | [`app-boot`](../packages/boot/app-boot), [`attachment`](../packages/attachment/attachment) |
| [`authorization`](../packages/credentials/authorization) | `credentials` | [`credentials`](../packages/credentials/credentials), [`error`](../packages/util/error) |
| [`credentials-local`](../packages/credentials/credentials-local) | `credentials` | [`atomic-write`](../packages/util/atomic-write), [`credentials`](../packages/credentials/credentials), [`home-paths`](../packages/util/home-paths), [`launch-environment`](../packages/util/launch-environment) |
| [`exec-host`](../packages/experimental/exec-host) | `experimental` | [`llm`](../packages/llm/llm) |
| [`experimental-webworker-runtime`](../packages/experimental/webworker-runtime) | `experimental` | [`client-connection`](../packages/client/connection), [`client-modules`](../packages/client/modules), [`host-webserver`](../packages/host/webserver) |
| [`im-telegram-store`](../packages/experimental/im-telegram-store) | `experimental` | [`credentials`](../packages/credentials/credentials), [`storage-domain`](../packages/storage/storage-domain) |
| [`llm-mock`](../packages/experimental/llm-mock) | `experimental` | [`llm`](../packages/llm/llm) |
| [`host-authentication-desktop`](../packages/host/authentication-desktop) | `host` | [`client-connection`](../packages/client/connection) |
| [`host-authentication-token`](../packages/host/authentication-token) | `host` | [`client-connection`](../packages/client/connection), [`device-hub`](../packages/host/device-hub), [`host-webserver`](../packages/host/webserver) |
| [`host-frontend-static`](../packages/host/frontend-static) | `host` | [`client-connection`](../packages/client/connection), [`host-webserver`](../packages/host/webserver) |
| [`lsp`](../packages/lsp/lsp) | `lsp` | [`llm`](../packages/llm/llm) |
| [`subprocess-local`](../packages/subprocess/subprocess-local) | `subprocess` | [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout) |
| [`remote-mock`](../packages/test-support/remote-mock) | `test-support` | [`typert-protocol`](../packages/typert/protocol) |
| [`session-data`](../packages/core/session-data) | `core` | [`session`](../packages/core/session) |
| [`skill-office`](../packages/skill/skill-office) | `skill` | [`skill`](../packages/skill/skill) |
| [`spill`](../packages/spill/spill) | `spill` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`deepseek-account`](../packages/account/deepseek-account) | `account` | [`authorization`](../packages/credentials/authorization), [`brand`](../packages/util/brand), [`credentials`](../packages/credentials/credentials), [`host-webserver`](../packages/host/webserver), [`typert-protocol`](../packages/typert/protocol), [`util-values`](../packages/util/values) |
| [`config-editor`](../packages/boot/config-editor) | `boot` | [`app-boot`](../packages/boot/app-boot), [`hmr`](../packages/boot/hmr) |
| [`upstream-skills`](../packages/connector/upstream-skills) | `connector` | [`skill`](../packages/skill/skill) |
| [`exec-host-local`](../packages/experimental/exec-host-local) | `experimental` | [`exec-host`](../packages/experimental/exec-host), [`subprocess`](../packages/subprocess/subprocess) |
| [`exec-host-ssh`](../packages/experimental/exec-host-ssh) | `experimental` | [`exec-host`](../packages/experimental/exec-host), [`llm`](../packages/llm/llm), [`subprocess`](../packages/subprocess/subprocess) |
| [`skill-badge`](../packages/experimental/skill-badge) | `experimental` | [`skill`](../packages/skill/skill) |
| [`sandbox`](../packages/sandbox/sandbox) | `sandbox` | [`error`](../packages/util/error), [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`sandbox-windows-acl`](../packages/sandbox/sandbox-windows-acl) | `sandbox` | [`skill`](../packages/skill/skill), [`subprocess`](../packages/subprocess/subprocess) |
| [`session-persistence`](../packages/session/session-persistence) | `session` | [`session`](../packages/core/session), [`timeout`](../packages/util/timeout) |
| [`settings`](../packages/settings/settings) | `settings` | [`brand`](../packages/util/brand), [`session`](../packages/core/session) |
| [`session-snapshot`](../packages/test-support/session-snapshot) | `test-support` | [`http-proxy`](../packages/util/http-proxy), [`session`](../packages/core/session) |
| [`util-bwrap`](../packages/util/bwrap) | `util` | [`sandbox`](../packages/sandbox/sandbox) |
| [`session-store`](../packages/core/session-store) | `core` | [`error`](../packages/util/error), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-data`](../packages/core/session-data) |
| [`fs`](../packages/fs/fs) | `fs` | [`error`](../packages/util/error), [`sandbox`](../packages/sandbox/sandbox) |
| [`spill-local`](../packages/spill/spill-local) | `spill` | [`spill`](../packages/spill/spill) |
| [`session-log-export`](../packages/session-query/session-log-export) | `session-query` | [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence) |
| [`deepseek-auth`](../packages/account/deepseek-auth) | `account` | [`credentials`](../packages/credentials/credentials), [`deepseek-account`](../packages/account/deepseek-account), [`error`](../packages/util/error), [`launch-environment`](../packages/util/launch-environment) |
| [`exec-host-ssh-config`](../packages/experimental/exec-host-ssh-config) | `experimental` | [`exec-host`](../packages/experimental/exec-host), [`exec-host-ssh`](../packages/experimental/exec-host-ssh) |
| [`experimental-speech-to-text`](../packages/experimental/speech-to-text) | `experimental` | [`settings`](../packages/settings/settings) |
| [`text-to-speech`](../packages/experimental/text-to-speech) | `experimental` | [`settings`](../packages/settings/settings) |
| [`ptc-runtime`](../packages/ptc-runtime/ptc-runtime) | `ptc-runtime` | [`attachment`](../packages/attachment/attachment), [`error`](../packages/util/error), [`sandbox`](../packages/sandbox/sandbox) |
| [`sandbox-local`](../packages/sandbox/sandbox-local) | `sandbox` | [`llm`](../packages/llm/llm), [`sandbox`](../packages/sandbox/sandbox), [`session`](../packages/core/session) |
| [`session-persistence-sqlite`](../packages/session/session-persistence-sqlite) | `session` | [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence) |
| [`session-projection`](../packages/session/session-projection) | `session` | [`session`](../packages/core/session), [`session-data`](../packages/core/session-data) |
| [`session-projection-cache`](../packages/session/session-projection-cache) | `session` | [`session`](../packages/core/session), [`session-data`](../packages/core/session-data), [`storage-domain`](../packages/storage/storage-domain) |
| [`shell`](../packages/shell/shell) | `shell` | [`sandbox`](../packages/sandbox/sandbox), [`subprocess`](../packages/subprocess/subprocess) |
| [`workspace`](../packages/workspace/workspace) | `workspace` | [`error`](../packages/util/error), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`storage`](../packages/storage/storage), [`storage-domain`](../packages/storage/storage-domain), [`typert-protocol`](../packages/typert/protocol) |
| [`util-file-operations`](../packages/util/file-operations) | `util` | [`fs`](../packages/fs/fs) |
| [`llm-deepseek`](../packages/llm/llm-deepseek) | `llm` | [`anonymous-user-id`](../packages/identity/anonymous-user-id), [`atomic-write`](../packages/util/atomic-write), [`attachment`](../packages/attachment/attachment), [`deepseek-llm-api-extensions`](../packages/llm/deepseek-llm-api-extensions), [`fs`](../packages/fs/fs), [`home-paths`](../packages/util/home-paths), [`launch-environment`](../packages/util/launch-environment), [`llm`](../packages/llm/llm), [`timeout`](../packages/util/timeout) |
| [`llm-pi-ai`](../packages/llm/llm-pi-ai) | `llm` | [`attachment`](../packages/attachment/attachment), [`authorization`](../packages/credentials/authorization), [`credentials`](../packages/credentials/credentials), [`fs`](../packages/fs/fs), [`launch-environment`](../packages/util/launch-environment), [`llm`](../packages/llm/llm), [`timeout`](../packages/util/timeout) |
| [`system-prompt`](../packages/core/system-prompt) | `core` | [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection) |
| [`fs-exec-host`](../packages/fs/fs-exec-host) | `fs` | [`fs`](../packages/fs/fs) |
| [`fs-local`](../packages/fs/fs-local) | `fs` | [`fs`](../packages/fs/fs) |
| [`fs-observation-policy`](../packages/fs/fs-observation-policy) | `fs` | [`fs`](../packages/fs/fs) |
| [`skill-filesystem`](../packages/skill/skill-filesystem) | `skill` | [`error`](../packages/util/error), [`fs`](../packages/fs/fs), [`home-paths`](../packages/util/home-paths), [`skill`](../packages/skill/skill) |
| [`api-workspace-controller`](../packages/api/workspace-controller) | `api` | [`api-gateway`](../packages/api/gateway), [`client-connection`](../packages/client/connection), [`error`](../packages/util/error), [`host-directory-picker`](../packages/host/directory-picker), [`session`](../packages/core/session), [`storage-domain`](../packages/storage/storage-domain), [`typert-protocol`](../packages/typert/protocol), [`workspace`](../packages/workspace/workspace) |
| [`experimental-api-speech-to-text`](../packages/experimental/api-speech-to-text) | `experimental` | [`experimental-speech-to-text`](../packages/experimental/speech-to-text), [`typert-protocol`](../packages/typert/protocol) |
| [`experimental-speech-to-text-sensevoice`](../packages/experimental/speech-to-text-sensevoice) | `experimental` | [`experimental-speech-to-text`](../packages/experimental/speech-to-text), [`subprocess`](../packages/subprocess/subprocess) |
| [`experimental-translator`](../packages/experimental/translator) | `experimental` | [`credentials`](../packages/credentials/credentials), [`launch-environment`](../packages/util/launch-environment), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-store`](../packages/core/session-store), [`timeout`](../packages/util/timeout), [`util-values`](../packages/util/values) |
| [`hook-protocol`](../packages/experimental/hook-protocol) | `experimental` | [`session`](../packages/core/session), [`shell`](../packages/shell/shell) |
| [`read-aloud`](../packages/experimental/read-aloud) | `experimental` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`text-to-speech`](../packages/experimental/text-to-speech), [`typert-protocol`](../packages/typert/protocol) |
| [`speech-to-text-deepseek`](../packages/experimental/speech-to-text-deepseek) | `experimental` | [`credentials`](../packages/credentials/credentials), [`deepseek-auth`](../packages/account/deepseek-auth), [`experimental-speech-to-text`](../packages/experimental/speech-to-text) |
| [`text-to-speech-deepseek`](../packages/experimental/text-to-speech-deepseek) | `experimental` | [`credentials`](../packages/credentials/credentials), [`deepseek-auth`](../packages/account/deepseek-auth), [`text-to-speech`](../packages/experimental/text-to-speech) |
| [`action-cards`](../packages/interaction/action-cards) | `interaction` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-store`](../packages/core/session-store), [`typert-protocol`](../packages/typert/protocol) |
| [`lsp-stdio`](../packages/lsp/lsp-stdio) | `lsp` | [`error`](../packages/util/error), [`fs`](../packages/fs/fs), [`llm`](../packages/llm/llm), [`lsp`](../packages/lsp/lsp), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout) |
| [`session-data-persisted`](../packages/session/session-data-persisted) | `session` | [`error`](../packages/util/error), [`session`](../packages/core/session), [`session-data`](../packages/core/session-data), [`session-persistence`](../packages/session/session-persistence), [`session-projection-cache`](../packages/session/session-projection-cache), [`session-store`](../packages/core/session-store) |
| [`session-format-catalog`](../packages/session/session-format-catalog) | `session` | [`session`](../packages/core/session), [`session-store`](../packages/core/session-store) |
| [`session-persistence-jsonl`](../packages/session/session-persistence-jsonl) | `session` | [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-store`](../packages/core/session-store) |
| [`session-stats`](../packages/session/session-stats) | `session` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection) |
| [`session-turn-outline`](../packages/session/session-turn-outline) | `session` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection) |
| [`bash-local`](../packages/shell/bash-local) | `shell` | [`shell`](../packages/shell/shell), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout) |
| [`pwsh-local`](../packages/shell/pwsh-local) | `shell` | [`shell`](../packages/shell/shell), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout) |
| [`llm-deepseek-api-key`](../packages/llm/llm-deepseek-api-key) | `llm` | [`credentials`](../packages/credentials/credentials), [`deepseek-auth`](../packages/account/deepseek-auth), [`launch-environment`](../packages/util/launch-environment), [`llm`](../packages/llm/llm), [`llm-deepseek`](../packages/llm/llm-deepseek) |
| [`agent`](../packages/core/agent) | `core` | [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-data`](../packages/core/session-data), [`session-projection`](../packages/session/session-projection), [`system-prompt`](../packages/core/system-prompt), [`typert-protocol`](../packages/typert/protocol), [`util-values`](../packages/util/values), [`workspace`](../packages/workspace/workspace) |
| [`cli-account`](../packages/connector/cli-account) | `connector` | [`subprocess`](../packages/subprocess/subprocess), [`system-prompt`](../packages/core/system-prompt) |
| [`deliverable-file-references`](../packages/deliverables/deliverable-file-references) | `deliverables` | [`system-prompt`](../packages/core/system-prompt) |
| [`experimental-client-ui-cot-translation`](../packages/experimental/client-ui-cot-translation) | `experimental` | [`experimental-translator`](../packages/experimental/translator) |
| [`persona`](../packages/preset/persona) | `preset` | [`system-prompt`](../packages/core/system-prompt) |
| [`llm-deepseek-account`](../packages/llm/llm-deepseek-account) | `llm` | [`agent`](../packages/core/agent), [`deepseek-account`](../packages/account/deepseek-account), [`deepseek-auth`](../packages/account/deepseek-auth), [`launch-environment`](../packages/util/launch-environment), [`llm`](../packages/llm/llm), [`llm-deepseek`](../packages/llm/llm-deepseek) |
| [`llm-retry`](../packages/llm/llm-retry) | `llm` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`timeout`](../packages/util/timeout) |
| [`agent-default-model`](../packages/core/agent-default-model) | `core` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm) |
| [`goal`](../packages/goal/goal) | `goal` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`typert-protocol`](../packages/typert/protocol) |
| [`web-deepseek-api`](../packages/web/web-deepseek-api) | `web` | [`agent`](../packages/core/agent), [`credentials`](../packages/credentials/credentials), [`deepseek-auth`](../packages/account/deepseek-auth), [`error`](../packages/util/error), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`web`](../packages/web/web) |
| [`web-search-deepseek`](../packages/web/web-search-deepseek) | `web` | [`agent`](../packages/core/agent), [`credentials`](../packages/credentials/credentials), [`deepseek-auth`](../packages/account/deepseek-auth), [`launch-environment`](../packages/util/launch-environment), [`session`](../packages/core/session), [`web`](../packages/web/web) |
| [`dingtalk`](../packages/connector/dingtalk) | `connector` | [`cli-account`](../packages/connector/cli-account), [`skill`](../packages/skill/skill) |
| [`feishu`](../packages/connector/feishu) | `connector` | [`cli-account`](../packages/connector/cli-account), [`skill`](../packages/skill/skill), [`subprocess`](../packages/subprocess/subprocess) |
| [`tencent-meeting`](../packages/connector/tencent-meeting) | `connector` | [`cli-account`](../packages/connector/cli-account), [`upstream-skills`](../packages/connector/upstream-skills) |
| [`wecom`](../packages/connector/wecom) | `connector` | [`cli-account`](../packages/connector/cli-account), [`upstream-skills`](../packages/connector/upstream-skills) |
| [`file-reference`](../packages/context/file-reference) | `context` | [`agent`](../packages/core/agent), [`typert-protocol`](../packages/typert/protocol) |
| [`harness-dev-context`](../packages/context/harness-dev-context) | `context` | [`agent`](../packages/core/agent), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`system-prompt`](../packages/core/system-prompt) |
| [`latest-reminder`](../packages/context/latest-reminder) | `context` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm) |
| [`time-context`](../packages/context/time-context) | `context` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`util-time`](../packages/util/time) |
| [`tmux-context`](../packages/context/tmux-context) | `context` | [`agent`](../packages/core/agent), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`shell`](../packages/shell/shell) |
| [`commands`](../packages/interaction/commands) | `interaction` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`typert-protocol`](../packages/typert/protocol) |
| [`user-approval`](../packages/interaction/user-approval) | `interaction` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`system-prompt`](../packages/core/system-prompt) |
| [`user-questions`](../packages/interaction/user-questions) | `interaction` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`typert-protocol`](../packages/typert/protocol) |
| [`jobs`](../packages/jobs/jobs) | `jobs` | [`agent`](../packages/core/agent), [`error`](../packages/util/error), [`session`](../packages/core/session), [`workspace`](../packages/workspace/workspace) |
| [`sandbox-policy`](../packages/sandbox/sandbox-policy) | `sandbox` | [`agent`](../packages/core/agent), [`sandbox`](../packages/sandbox/sandbox), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`system-prompt`](../packages/core/system-prompt) |
| [`session-telemetry`](../packages/session/session-telemetry) | `session` | [`agent`](../packages/core/agent), [`session`](../packages/core/session) |
| [`session-title`](../packages/session/session-title) | `session` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection) |
| [`working-directory`](../packages/session/working-directory) | `session` | [`agent`](../packages/core/agent), [`error`](../packages/util/error), [`fs`](../packages/fs/fs), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection) |
| [`terminal`](../packages/terminal/terminal) | `terminal` | [`agent`](../packages/core/agent), [`error`](../packages/util/error) |
| [`loader-smoke`](../packages/test-support/loader-smoke) | `test-support` | [`agent`](../packages/core/agent), [`http-proxy`](../packages/util/http-proxy), [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`workflow`](../packages/workflow/workflow) | `workflow` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`tools`](../packages/core/tools) | `core` | [`agent`](../packages/core/agent), [`error`](../packages/util/error), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`system-prompt`](../packages/core/system-prompt), [`user-approval`](../packages/interaction/user-approval) |
| [`command-goal`](../packages/goal/command-goal) | `goal` | [`commands`](../packages/interaction/commands), [`goal`](../packages/goal/goal), [`llm`](../packages/llm/llm) |
| [`fs-sandbox`](../packages/fs/fs-sandbox) | `fs` | [`fs`](../packages/fs/fs), [`fs-local`](../packages/fs/fs-local), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy) |
| [`compaction`](../packages/compaction/compaction) | `compaction` | [`commands`](../packages/interaction/commands), [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`file-reference-local`](../packages/context/file-reference-local) | `context` | [`agent`](../packages/core/agent), [`file-reference`](../packages/context/file-reference), [`system-prompt`](../packages/core/system-prompt), [`working-directory`](../packages/session/working-directory) |
| [`working-directory-context`](../packages/context/working-directory-context) | `context` | [`agent`](../packages/core/agent), [`system-prompt`](../packages/core/system-prompt), [`working-directory`](../packages/session/working-directory) |
| [`sandbox-policy-git`](../packages/experimental/sandbox-policy-git) | `experimental` | [`agent`](../packages/core/agent), [`fs`](../packages/fs/fs), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`working-directory`](../packages/session/working-directory) |
| [`command-feedback`](../packages/feedback/command-feedback) | `feedback` | [`anonymous-user-id`](../packages/identity/anonymous-user-id), [`commands`](../packages/interaction/commands), [`session`](../packages/core/session), [`typert-protocol`](../packages/typert/protocol) |
| [`permission-presets`](../packages/interaction/permission-presets) | `interaction` | [`agent`](../packages/core/agent), [`commands`](../packages/interaction/commands), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`shell`](../packages/shell/shell), [`typert-protocol`](../packages/typert/protocol), [`user-approval`](../packages/interaction/user-approval) |
| [`jobs-local`](../packages/jobs/jobs-local) | `jobs` | [`agent`](../packages/core/agent), [`jobs`](../packages/jobs/jobs), [`scope`](../packages/core/scope), [`timeout`](../packages/util/timeout) |
| [`ptc-runtime-node`](../packages/ptc-runtime/ptc-runtime-node) | `ptc-runtime` | [`fs`](../packages/fs/fs), [`ptc-runtime`](../packages/ptc-runtime/ptc-runtime), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout) |
| [`session-environment`](../packages/session/session-environment) | `session` | [`agent`](../packages/core/agent), [`fs`](../packages/fs/fs), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`system-prompt`](../packages/core/system-prompt), [`working-directory`](../packages/session/working-directory), [`workspace`](../packages/workspace/workspace) |
| [`session-title-llm`](../packages/session/session-title-llm) | `session` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-title`](../packages/session/session-title), [`timeout`](../packages/util/timeout) |
| [`bash-sandbox`](../packages/shell/bash-sandbox) | `shell` | [`bash-local`](../packages/shell/bash-local), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`shell`](../packages/shell/shell) |
| [`pwsh-sandbox`](../packages/shell/pwsh-sandbox) | `shell` | [`pwsh-local`](../packages/shell/pwsh-local), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`shell`](../packages/shell/shell) |
| [`otel`](../packages/telemetry/otel) | `telemetry` | [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`shell`](../packages/shell/shell), [`subprocess`](../packages/subprocess/subprocess), [`working-directory`](../packages/session/working-directory) |
| [`terminal-bash`](../packages/terminal/terminal-bash) | `terminal` | [`agent`](../packages/core/agent), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`subprocess`](../packages/subprocess/subprocess), [`terminal`](../packages/terminal/terminal), [`working-directory`](../packages/session/working-directory) |
| [`agent-loop`](../packages/core/agent-loop) | `core` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-data`](../packages/core/session-data), [`session-projection`](../packages/session/session-projection), [`session-store`](../packages/core/session-store), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`agent-tool-presentation`](../packages/core/agent-tool-presentation) | `core` | [`tools`](../packages/core/tools) |
| [`tool-registry-native`](../packages/core/tool-registry-native) | `core` | [`tools`](../packages/core/tools) |
| [`tool-registry-ptc`](../packages/core/tool-registry-ptc) | `core` | [`agent`](../packages/core/agent), [`error`](../packages/util/error), [`llm`](../packages/llm/llm), [`ptc-runtime`](../packages/ptc-runtime/ptc-runtime), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`tools`](../packages/core/tools), [`user-approval`](../packages/interaction/user-approval), [`working-directory`](../packages/session/working-directory) |
| [`tool-goal`](../packages/goal/tool-goal) | `goal` | [`agent`](../packages/core/agent), [`goal`](../packages/goal/goal), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`tool-fs`](../packages/fs/tool-fs) | `fs` | [`attachment`](../packages/attachment/attachment), [`error`](../packages/util/error), [`fs`](../packages/fs/fs), [`llm`](../packages/llm/llm), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`session-store`](../packages/core/session-store), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`user-approval`](../packages/interaction/user-approval), [`working-directory`](../packages/session/working-directory) |
| [`tool-fs-search`](../packages/fs/tool-fs-search) | `fs` | [`llm`](../packages/llm/llm), [`output-retention`](../packages/util/output-retention), [`session`](../packages/core/session), [`spill`](../packages/spill/spill), [`subprocess`](../packages/subprocess/subprocess), [`system-prompt`](../packages/core/system-prompt), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`tool-str-replace-editor`](../packages/fs/tool-str-replace-editor) | `fs` | [`fs`](../packages/fs/fs), [`output-retention`](../packages/util/output-retention), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`tools`](../packages/core/tools) |
| [`tool-skill`](../packages/skill/tool-skill) | `skill` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`skill`](../packages/skill/skill), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`tool-workspace-dependencies`](../packages/skill/tool-workspace-dependencies) | `skill` | [`error`](../packages/util/error), [`tools`](../packages/core/tools) |
| [`tool-web`](../packages/web/tool-web) | `web` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`web`](../packages/web/web) |
| [`tool-todo`](../packages/todo/tool-todo) | `todo` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`tools`](../packages/core/tools) |
| [`plan-mode`](../packages/plan/plan-mode) | `plan` | [`agent`](../packages/core/agent), [`commands`](../packages/interaction/commands), [`error`](../packages/util/error), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`user-questions`](../packages/interaction/user-questions) |
| [`command-compact`](../packages/compaction/command-compact) | `compaction` | [`commands`](../packages/interaction/commands), [`compaction`](../packages/compaction/compaction) |
| [`compaction-image-offload`](../packages/compaction/compaction-image-offload) | `compaction` | [`agent`](../packages/core/agent), [`compaction`](../packages/compaction/compaction), [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`cua-macos`](../packages/computer-use/cua-macos) | `computer-use` | [`agent`](../packages/core/agent), [`computer-use`](../packages/computer-use/computer-use), [`llm`](../packages/llm/llm), [`subprocess`](../packages/subprocess/subprocess), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`user-questions`](../packages/interaction/user-questions) |
| [`cua-windows`](../packages/computer-use/cua-windows) | `computer-use` | [`agent`](../packages/core/agent), [`computer-use`](../packages/computer-use/computer-use), [`subprocess`](../packages/subprocess/subprocess), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`user-questions`](../packages/interaction/user-questions) |
| [`agent-instructions`](../packages/context/agent-instructions) | `context` | [`agent`](../packages/core/agent), [`fs`](../packages/fs/fs), [`home-paths`](../packages/util/home-paths), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`tool-present`](../packages/deliverables/tool-present) | `deliverables` | [`agent`](../packages/core/agent), [`fs`](../packages/fs/fs), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`workspace-changes`](../packages/deliverables/workspace-changes) | `deliverables` | [`agent`](../packages/core/agent), [`fs`](../packages/fs/fs), [`session`](../packages/core/session), [`subprocess`](../packages/subprocess/subprocess), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`experimental-browser-use-chrome-devtools-mcp`](../packages/experimental/browser-use-chrome-devtools-mcp) | `experimental` | [`agent`](../packages/core/agent), [`browser-use`](../packages/browser-use/browser-use), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`experimental-browser-use-playwright-mcp`](../packages/experimental/browser-use-playwright-mcp) | `experimental` | [`agent`](../packages/core/agent), [`browser-use`](../packages/browser-use/browser-use), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`experimental-browser-use-stagehand-native`](../packages/experimental/browser-use-stagehand-native) | `experimental` | [`agent`](../packages/core/agent), [`browser-use`](../packages/browser-use/browser-use), [`error`](../packages/util/error), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`experimental-computer-use-cua-driver-native`](../packages/experimental/computer-use-cua-driver-native) | `experimental` | [`computer-use`](../packages/computer-use/computer-use), [`error`](../packages/util/error), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`experimental-liveshare`](../packages/experimental/liveshare) | `experimental` | [`error`](../packages/util/error), [`fs`](../packages/fs/fs), [`scope`](../packages/core/scope), [`tools`](../packages/core/tools) |
| [`hooks-codex`](../packages/experimental/hooks-codex) | `experimental` | [`agent`](../packages/core/agent), [`hook-protocol`](../packages/experimental/hook-protocol), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`session-title-all-prompts-llm`](../packages/experimental/session-title-all-prompts-llm) | `experimental` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-title`](../packages/session/session-title), [`session-title-llm`](../packages/session/session-title-llm) |
| [`terminal-panel`](../packages/experimental/terminal-panel) | `experimental` | [`api-terminal-controller`](../packages/api/terminal-controller), [`output-retention`](../packages/util/output-retention), [`terminal`](../packages/terminal/terminal), [`tools`](../packages/core/tools) |
| [`timeline`](../packages/experimental/timeline) | `experimental` | [`error`](../packages/util/error), [`scope`](../packages/core/scope), [`session-store`](../packages/core/session-store), [`tools`](../packages/core/tools) |
| [`tool-exec-host`](../packages/experimental/tool-exec-host) | `experimental` | [`agent`](../packages/core/agent), [`exec-host`](../packages/experimental/exec-host), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`tool-terminal`](../packages/experimental/tool-terminal) | `experimental` | [`agent`](../packages/core/agent), [`jobs`](../packages/jobs/jobs), [`llm`](../packages/llm/llm), [`output-retention`](../packages/util/output-retention), [`system-prompt`](../packages/core/system-prompt), [`terminal`](../packages/terminal/terminal), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`cordis-host-runner`](../packages/extensions/cordis-host-runner) | `extensions` | [`agent`](../packages/core/agent), [`app-boot`](../packages/boot/app-boot), [`error`](../packages/util/error), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`tools`](../packages/core/tools), [`typert-protocol`](../packages/typert/protocol) |
| [`message-feedback`](../packages/feedback/message-feedback) | `feedback` | [`command-feedback`](../packages/feedback/command-feedback), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`typert-protocol`](../packages/typert/protocol) |
| [`repeat-tool-reminder`](../packages/guard/repeat-tool-reminder) | `guard` | [`agent`](../packages/core/agent), [`tools`](../packages/core/tools) |
| [`tool-call-timeout-policy`](../packages/guard/timeout-policy) | `guard` | [`llm`](../packages/llm/llm), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools) |
| [`host-product-telemetry-otel`](../packages/host/product-telemetry-otel) | `host` | [`otel`](../packages/telemetry/otel) |
| [`tool-ask-user`](../packages/interaction/tool-ask-user) | `interaction` | [`agent`](../packages/core/agent), [`tools`](../packages/core/tools), [`user-questions`](../packages/interaction/user-questions) |
| [`tool-jobs`](../packages/jobs/tool-jobs) | `jobs` | [`agent`](../packages/core/agent), [`jobs`](../packages/jobs/jobs), [`llm`](../packages/llm/llm), [`output-retention`](../packages/util/output-retention), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`tool-lsp`](../packages/lsp/tool-lsp) | `lsp` | [`llm`](../packages/llm/llm), [`lsp`](../packages/lsp/lsp), [`system-prompt`](../packages/core/system-prompt), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`mcp-resources`](../packages/mcp/mcp-resources) | `mcp` | [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`agent-preset-registry`](../packages/preset/agent-preset-registry) | `preset` | [`agent`](../packages/core/agent), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`settings`](../packages/settings/settings), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`typert-protocol`](../packages/typert/protocol) |
| [`session-checkpoint-policy`](../packages/session/session-checkpoint-policy) | `session` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`tools`](../packages/core/tools) |
| [`session-log-deepseek`](../packages/session/session-log-deepseek) | `session` | [`deepseek-llm-api-extensions`](../packages/llm/deepseek-llm-api-extensions), [`otel`](../packages/telemetry/otel), [`session`](../packages/core/session) |
| [`session-title-first-prompt-llm`](../packages/session/session-title-first-prompt-llm) | `session` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-title`](../packages/session/session-title), [`session-title-llm`](../packages/session/session-title-llm) |
| [`shell-env`](../packages/shell/shell-env) | `shell` | [`app-boot`](../packages/boot/app-boot), [`error`](../packages/util/error), [`home-paths`](../packages/util/home-paths), [`shell`](../packages/shell/shell), [`tools`](../packages/core/tools) |
| [`tool-bash-persistent`](../packages/shell/tool-bash-persistent) | `shell` | [`agent`](../packages/core/agent), [`output-retention`](../packages/util/output-retention), [`terminal`](../packages/terminal/terminal), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`tool-pwsh-persistent`](../packages/shell/tool-pwsh-persistent) | `shell` | [`agent`](../packages/core/agent), [`output-retention`](../packages/util/output-retention), [`terminal`](../packages/terminal/terminal), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`ssh`](../packages/ssh/ssh) | `ssh` | [`brand`](../packages/util/brand), [`fs`](../packages/fs/fs), [`fs-local`](../packages/fs/fs-local), [`fs-sandbox`](../packages/fs/fs-sandbox), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-local`](../packages/sandbox/sandbox-local), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session-data-persisted`](../packages/session/session-data-persisted), [`session-projection`](../packages/session/session-projection), [`subprocess`](../packages/subprocess/subprocess), [`subprocess-local`](../packages/subprocess/subprocess-local), [`util-values`](../packages/util/values) |
| [`llm-replay`](../packages/test-support/llm-replay) | `test-support` | [`compaction`](../packages/compaction/compaction), [`deepseek-llm-api-extensions`](../packages/llm/deepseek-llm-api-extensions), [`llm`](../packages/llm/llm), [`session`](../packages/core/session) |
| [`tool-testkit`](../packages/test-support/tool-testkit) | `test-support` | [`llm`](../packages/llm/llm), [`tools`](../packages/core/tools) |
| [`tool-workflow`](../packages/workflow/tool-workflow) | `workflow` | [`agent`](../packages/core/agent), [`jobs`](../packages/jobs/jobs), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`workflow`](../packages/workflow/workflow) |
| [`plugin-package-inventory-deepseek`](../packages/llm/plugin-package-inventory-deepseek) | `llm` | [`agent`](../packages/core/agent), [`agent-preset-registry`](../packages/preset/agent-preset-registry), [`deepseek-llm-api-extensions`](../packages/llm/deepseek-llm-api-extensions), [`session`](../packages/core/session) |
| [`token-meter`](../packages/llm/token-meter) | `llm` | [`compaction`](../packages/compaction/compaction), [`compaction-image-offload`](../packages/compaction/compaction-image-offload), [`llm`](../packages/llm/llm), [`llm-retry`](../packages/llm/llm-retry), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`session-store`](../packages/core/session-store) |
| [`session-query`](../packages/session-query/session-query) | `session-query` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-data`](../packages/core/session-data), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`session-store`](../packages/core/session-store), [`session-title`](../packages/session/session-title), [`tool-todo`](../packages/todo/tool-todo) |
| [`deepseek-chat-import`](../packages/account/deepseek-chat-import) | `account` | [`error`](../packages/util/error), [`session`](../packages/core/session), [`session-store`](../packages/core/session-store), [`session-title`](../packages/session/session-title), [`tool-web`](../packages/web/tool-web) |
| [`api-settings-controller`](../packages/api/settings-controller) | `api` | [`agent-default-model`](../packages/core/agent-default-model), [`agent-preset-registry`](../packages/preset/agent-preset-registry), [`credentials`](../packages/credentials/credentials), [`llm`](../packages/llm/llm), [`native-command`](../packages/util/native-command), [`session`](../packages/core/session), [`settings`](../packages/settings/settings), [`typert-protocol`](../packages/typert/protocol) |
| [`web-app`](../packages/bundle/web-app) | `bundle` | [`shell-env`](../packages/shell/shell-env) |
| [`cua`](../packages/computer-use/cua) | `computer-use` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`error`](../packages/util/error), [`ptc-runtime-node`](../packages/ptc-runtime/ptc-runtime-node), [`scope`](../packages/core/scope), [`tool-registry-ptc`](../packages/core/tool-registry-ptc), [`tools`](../packages/core/tools), [`user-questions`](../packages/interaction/user-questions) |
| [`experimental-auto-review`](../packages/experimental/auto-review) | `experimental` | [`agent`](../packages/core/agent), [`agent-instructions`](../packages/context/agent-instructions), [`llm`](../packages/llm/llm), [`permission-presets`](../packages/interaction/permission-presets), [`session`](../packages/core/session), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`experimental-forge-session`](../packages/experimental/forge-session) | `experimental` | [`experimental-forge`](../packages/experimental/forge), [`llm`](../packages/llm/llm), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`session-store`](../packages/core/session-store), [`shell`](../packages/shell/shell), [`shell-env`](../packages/shell/shell-env), [`tools`](../packages/core/tools) |
| [`im`](../packages/experimental/im) | `experimental` | [`agent`](../packages/core/agent), [`agent-preset-registry`](../packages/preset/agent-preset-registry), [`attachment`](../packages/attachment/attachment), [`fs`](../packages/fs/fs), [`llm`](../packages/llm/llm), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`storage-domain`](../packages/storage/storage-domain), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`webhook`](../packages/experimental/webhook) | `experimental` | [`agent`](../packages/core/agent), [`agent-default-model`](../packages/core/agent-default-model), [`agent-preset-registry`](../packages/preset/agent-preset-registry), [`llm`](../packages/llm/llm), [`permission-presets`](../packages/interaction/permission-presets), [`session`](../packages/core/session), [`session-title`](../packages/session/session-title), [`workspace`](../packages/workspace/workspace) |
| [`tool-cordis`](../packages/extensions/tool-cordis) | `extensions` | [`agent`](../packages/core/agent), [`cordis-host-runner`](../packages/extensions/cordis-host-runner), [`tools`](../packages/core/tools) |
| [`host-plugin-inventory`](../packages/host/plugin-inventory) | `host` | [`agent-preset-registry`](../packages/preset/agent-preset-registry), [`brand`](../packages/util/brand), [`typert-protocol`](../packages/typert/protocol) |
| [`mcp-client`](../packages/mcp/mcp-client) | `mcp` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`authorization`](../packages/credentials/authorization), [`credentials`](../packages/credentials/credentials), [`error`](../packages/util/error), [`host-webserver`](../packages/host/webserver), [`llm`](../packages/llm/llm), [`mcp-resources`](../packages/mcp/mcp-resources), [`output-retention`](../packages/util/output-retention), [`scope`](../packages/core/scope), [`subprocess`](../packages/subprocess/subprocess), [`system-prompt`](../packages/core/system-prompt), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools) |
| [`agent-preset`](../packages/preset/agent-preset) | `preset` | [`agent-preset-registry`](../packages/preset/agent-preset-registry) |
| [`session-telemetry-otel`](../packages/session/session-telemetry-otel) | `session` | [`anonymous-user-id`](../packages/identity/anonymous-user-id), [`command-feedback`](../packages/feedback/command-feedback), [`llm`](../packages/llm/llm), [`message-feedback`](../packages/feedback/message-feedback), [`otel`](../packages/telemetry/otel), [`session`](../packages/core/session), [`session-store`](../packages/core/session-store), [`session-telemetry`](../packages/session/session-telemetry) |
| [`tool-bash`](../packages/shell/tool-bash) | `shell` | [`agent`](../packages/core/agent), [`jobs`](../packages/jobs/jobs), [`llm`](../packages/llm/llm), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`shell`](../packages/shell/shell), [`shell-env`](../packages/shell/shell-env), [`subprocess`](../packages/subprocess/subprocess), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`user-approval`](../packages/interaction/user-approval), [`working-directory`](../packages/session/working-directory) |
| [`tool-pwsh`](../packages/shell/tool-pwsh) | `shell` | [`agent`](../packages/core/agent), [`jobs`](../packages/jobs/jobs), [`llm`](../packages/llm/llm), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`shell`](../packages/shell/shell), [`shell-env`](../packages/shell/shell-env), [`subprocess`](../packages/subprocess/subprocess), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`user-approval`](../packages/interaction/user-approval), [`working-directory`](../packages/session/working-directory) |
| [`fs-ssh`](../packages/ssh/fs-ssh) | `ssh` | [`fs`](../packages/fs/fs), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`ssh`](../packages/ssh/ssh) |
| [`sandbox-ssh`](../packages/ssh/sandbox-ssh) | `ssh` | [`sandbox`](../packages/sandbox/sandbox), [`ssh`](../packages/ssh/ssh) |
| [`subprocess-ssh`](../packages/ssh/subprocess-ssh) | `ssh` | [`ssh`](../packages/ssh/ssh), [`subprocess`](../packages/subprocess/subprocess), [`subprocess-local`](../packages/subprocess/subprocess-local) |
| [`agent-loop-testkit`](../packages/test-support/agent-loop-testkit) | `test-support` | [`agent`](../packages/core/agent), [`agent-loop`](../packages/core/agent-loop), [`fs-local`](../packages/fs/fs-local), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-data`](../packages/core/session-data), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`session-store`](../packages/core/session-store), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory), [`working-directory-context`](../packages/context/working-directory-context) |
| [`subagent`](../packages/subagent/subagent) | `subagent` | [`agent`](../packages/core/agent), [`agent-preset-registry`](../packages/preset/agent-preset-registry), [`attachment`](../packages/attachment/attachment), [`llm`](../packages/llm/llm), [`permission-presets`](../packages/interaction/permission-presets), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`session-query`](../packages/session-query/session-query), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`typert-protocol`](../packages/typert/protocol), [`user-approval`](../packages/interaction/user-approval), [`util-time`](../packages/util/time), [`working-directory`](../packages/session/working-directory), [`workspace`](../packages/workspace/workspace) |
| [`spill-policy`](../packages/spill/spill-policy) | `spill` | [`attachment`](../packages/attachment/attachment), [`fs`](../packages/fs/fs), [`llm`](../packages/llm/llm), [`output-retention`](../packages/util/output-retention), [`session`](../packages/core/session), [`spill`](../packages/spill/spill), [`token-meter`](../packages/llm/token-meter), [`tools`](../packages/core/tools) |
| [`session-query-sqlite`](../packages/session-query/session-query-sqlite) | `session-query` | [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-query`](../packages/session-query/session-query) |
| [`tool-session-list`](../packages/session-query/tool-session-list) | `session-query` | [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`session-query`](../packages/session-query/session-query), [`session-title`](../packages/session/session-title), [`tools`](../packages/core/tools), [`workspace`](../packages/workspace/workspace) |
| [`acp`](../packages/acp/acp) | `acp` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`llm`](../packages/llm/llm), [`mcp-client`](../packages/mcp/mcp-client), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`token-meter`](../packages/llm/token-meter), [`user-approval`](../packages/interaction/user-approval) |
| [`plugin-manager`](../packages/boot/plugin-manager) | `boot` | [`error`](../packages/util/error), [`hmr`](../packages/boot/hmr), [`host-plugin-inventory`](../packages/host/plugin-inventory), [`llm`](../packages/llm/llm), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`subprocess`](../packages/subprocess/subprocess), [`tools`](../packages/core/tools), [`typert-protocol`](../packages/typert/protocol), [`user-approval`](../packages/interaction/user-approval) |
| [`compaction-tool-result-pruner`](../packages/compaction/compaction-tool-result-pruner) | `compaction` | [`compaction`](../packages/compaction/compaction), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`token-meter`](../packages/llm/token-meter) |
| [`client-ui-sidechat`](../packages/experimental/client-ui-sidechat) | `experimental` | [`agent`](../packages/core/agent), [`session`](../packages/core/session), [`session-query`](../packages/session-query/session-query), [`session-store`](../packages/core/session-store) |
| [`experimental-browser-use-runtime`](../packages/experimental/browser-use-runtime) | `experimental` | [`agent`](../packages/core/agent), [`browser-use`](../packages/browser-use/browser-use), [`error`](../packages/util/error), [`mcp-client`](../packages/mcp/mcp-client), [`scope`](../packages/core/scope), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`experimental-claude-code-mods`](../packages/experimental/claude-code-mods) | `experimental` | [`agent`](../packages/core/agent), [`commands`](../packages/interaction/commands), [`error`](../packages/util/error), [`fs`](../packages/fs/fs), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`storage-domain`](../packages/storage/storage-domain), [`subprocess`](../packages/subprocess/subprocess), [`token-meter`](../packages/llm/token-meter), [`tools`](../packages/core/tools), [`typert-protocol`](../packages/typert/protocol), [`user-questions`](../packages/interaction/user-questions), [`working-directory`](../packages/session/working-directory) |
| [`experimental-forge-github`](../packages/experimental/forge-github) | `experimental` | [`experimental-forge`](../packages/experimental/forge), [`experimental-forge-session`](../packages/experimental/forge-session), [`settings`](../packages/settings/settings), [`subprocess`](../packages/subprocess/subprocess) |
| [`experimental-worktree`](../packages/experimental/worktree) | `experimental` | [`agent`](../packages/core/agent), [`error`](../packages/util/error), [`fs`](../packages/fs/fs), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`session-query`](../packages/session-query/session-query), [`session-store`](../packages/core/session-store), [`settings`](../packages/settings/settings), [`subprocess`](../packages/subprocess/subprocess), [`working-directory`](../packages/session/working-directory), [`workspace`](../packages/workspace/workspace) |
| [`forge-gitlab`](../packages/experimental/forge-gitlab) | `experimental` | [`experimental-forge`](../packages/experimental/forge), [`experimental-forge-session`](../packages/experimental/forge-session), [`settings`](../packages/settings/settings), [`subprocess`](../packages/subprocess/subprocess) |
| [`im-connector`](../packages/experimental/im-connector) | `experimental` | [`authorization`](../packages/credentials/authorization), [`credentials`](../packages/credentials/credentials), [`im`](../packages/experimental/im), [`storage-domain`](../packages/storage/storage-domain) |
| [`im-session-commands`](../packages/experimental/im-session-commands) | `experimental` | [`agent`](../packages/core/agent), [`commands`](../packages/interaction/commands), [`im`](../packages/experimental/im), [`session`](../packages/core/session), [`storage-domain`](../packages/storage/storage-domain) |
| [`tool-session-query`](../packages/experimental/tool-session-query) | `experimental` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-query`](../packages/session-query/session-query), [`system-prompt`](../packages/core/system-prompt), [`timeout`](../packages/util/timeout), [`tools`](../packages/core/tools) |
| [`webhook-github`](../packages/experimental/webhook-github) | `experimental` | [`credentials`](../packages/credentials/credentials), [`host-webserver`](../packages/host/webserver), [`session`](../packages/core/session), [`webhook`](../packages/experimental/webhook) |
| [`mcp-manager`](../packages/mcp/mcp-manager) | `mcp` | [`credentials`](../packages/credentials/credentials), [`mcp-client`](../packages/mcp/mcp-client), [`tools`](../packages/core/tools), [`typert-protocol`](../packages/typert/protocol), [`util-values`](../packages/util/values) |
| [`goal-round-driver`](../packages/goal/goal-round-driver) | `goal` | [`agent`](../packages/core/agent), [`goal`](../packages/goal/goal), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent) |
| [`subagent-acp`](../packages/subagent/subagent-acp) | `subagent` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout) |
| [`subagent-claude-code`](../packages/subagent/subagent-claude-code) | `subagent` | [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout) |
| [`subagent-codex`](../packages/subagent/subagent-codex) | `subagent` | [`error`](../packages/util/error), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`subprocess`](../packages/subprocess/subprocess), [`timeout`](../packages/util/timeout) |
| [`subagent-fork-in-process`](../packages/subagent/subagent-fork-in-process) | `subagent` | [`subagent`](../packages/subagent/subagent) |
| [`subagent-spawn-in-process`](../packages/subagent/subagent-spawn-in-process) | `subagent` | [`subagent`](../packages/subagent/subagent) |
| [`tool-subagent`](../packages/subagent/tool-subagent) | `subagent` | [`agent`](../packages/core/agent), [`agent-preset-registry`](../packages/preset/agent-preset-registry), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`api-session-controller`](../packages/api/session-controller) | `api` | [`agent`](../packages/core/agent), [`agent-default-model`](../packages/core/agent-default-model), [`agent-preset-registry`](../packages/preset/agent-preset-registry), [`api-gateway`](../packages/api/gateway), [`attachment`](../packages/attachment/attachment), [`client-connection`](../packages/client/connection), [`client-file-upload`](../packages/client/file-upload), [`commands`](../packages/interaction/commands), [`fs`](../packages/fs/fs), [`llm`](../packages/llm/llm), [`scope`](../packages/core/scope), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`session-query`](../packages/session-query/session-query), [`session-title`](../packages/session/session-title), [`skill`](../packages/skill/skill), [`subagent`](../packages/subagent/subagent), [`typert-protocol`](../packages/typert/protocol), [`typert-registry`](../packages/typert/registry), [`util-time`](../packages/util/time), [`util-values`](../packages/util/values), [`util-workspace-path`](../packages/util/workspace-path), [`working-directory`](../packages/session/working-directory), [`workspace`](../packages/workspace/workspace) |
| [`plugin-market`](../packages/boot/plugin-market) | `boot` | [`error`](../packages/util/error), [`plugin-manager`](../packages/boot/plugin-manager), [`settings`](../packages/settings/settings), [`subprocess`](../packages/subprocess/subprocess), [`tools`](../packages/core/tools), [`typert-protocol`](../packages/typert/protocol) |
| [`headless`](../packages/bundle/headless) | `bundle` | [`agent`](../packages/core/agent), [`agent-default-model`](../packages/core/agent-default-model), [`fs`](../packages/fs/fs), [`llm`](../packages/llm/llm), [`permission-presets`](../packages/interaction/permission-presets), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`session-query`](../packages/session-query/session-query), [`subagent`](../packages/subagent/subagent), [`user-approval`](../packages/interaction/user-approval) |
| [`compaction-basic`](../packages/compaction/compaction-basic) | `compaction` | [`agent`](../packages/core/agent), [`commands`](../packages/interaction/commands), [`compaction`](../packages/compaction/compaction), [`compaction-tool-result-pruner`](../packages/compaction/compaction-tool-result-pruner), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`token-meter`](../packages/llm/token-meter) |
| [`session-reference`](../packages/context/session-reference) | `context` | [`agent`](../packages/core/agent), [`compaction`](../packages/compaction/compaction), [`llm`](../packages/llm/llm), [`output-retention`](../packages/util/output-retention), [`session`](../packages/core/session), [`session-projection`](../packages/session/session-projection), [`session-query`](../packages/session-query/session-query), [`session-title`](../packages/session/session-title), [`spill`](../packages/spill/spill), [`subagent`](../packages/subagent/subagent), [`system-prompt`](../packages/core/system-prompt), [`typert-protocol`](../packages/typert/protocol) |
| [`tool-document`](../packages/document/tool-document) | `document` | [`agent`](../packages/core/agent), [`attachment`](../packages/attachment/attachment), [`error`](../packages/util/error), [`fs`](../packages/fs/fs), [`llm`](../packages/llm/llm), [`office-kit`](../packages/document/office-kit), [`skill`](../packages/skill/skill), [`subagent`](../packages/subagent/subagent), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`client-ui-connectors`](../packages/experimental/client-ui-connectors) | `experimental` | [`credentials`](../packages/credentials/credentials), [`mcp-manager`](../packages/mcp/mcp-manager) |
| [`client-ui-im-connector`](../packages/experimental/client-ui-im-connector) | `experimental` | [`im-connector`](../packages/experimental/im-connector) |
| [`experimental-client-ui-forge`](../packages/experimental/client-ui-forge) | `experimental` | [`experimental-forge`](../packages/experimental/forge), [`experimental-worktree`](../packages/experimental/worktree), [`fs`](../packages/fs/fs), [`session-store`](../packages/core/session-store), [`timeout`](../packages/util/timeout) |
| [`experimental-subagent-oar`](../packages/experimental/subagent-oar) | `experimental` | [`error`](../packages/util/error), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`subprocess`](../packages/subprocess/subprocess) |
| [`experimental-tool-subagent-oar`](../packages/experimental/tool-subagent-oar) | `experimental` | [`subagent`](../packages/subagent/subagent), [`tools`](../packages/core/tools) |
| [`experimental-tool-worktree`](../packages/experimental/tool-worktree) | `experimental` | [`experimental-worktree`](../packages/experimental/worktree), [`tools`](../packages/core/tools) |
| [`hooks-claude-code`](../packages/experimental/hooks-claude-code) | `experimental` | [`agent`](../packages/core/agent), [`hook-protocol`](../packages/experimental/hook-protocol), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`tools`](../packages/core/tools), [`working-directory`](../packages/session/working-directory) |
| [`im-connector-lark`](../packages/experimental/im-connector-lark) | `experimental` | [`im-connector`](../packages/experimental/im-connector) |
| [`im-connector-qq`](../packages/experimental/im-connector-qq) | `experimental` | [`im-connector`](../packages/experimental/im-connector) |
| [`tool-ralph`](../packages/experimental/tool-ralph) | `experimental` | [`agent`](../packages/core/agent), [`error`](../packages/util/error), [`llm`](../packages/llm/llm), [`subagent`](../packages/subagent/subagent), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools), [`workflow`](../packages/workflow/workflow) |
| [`creation-recommendations`](../packages/extensions/creation-recommendations) | `extensions` | [`llm`](../packages/llm/llm), [`plugin-manager`](../packages/boot/plugin-manager), [`session`](../packages/core/session), [`skill`](../packages/skill/skill), [`tools`](../packages/core/tools) |
| [`plugin-recommendations`](../packages/extensions/plugin-recommendations) | `extensions` | [`app-boot`](../packages/boot/app-boot), [`llm`](../packages/llm/llm), [`plugin-manager`](../packages/boot/plugin-manager), [`skill`](../packages/skill/skill), [`typert-protocol`](../packages/typert/protocol) |
| [`sdk-protocol`](../packages/sdk/protocol) | `sdk` | [`commands`](../packages/interaction/commands), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`user-questions`](../packages/interaction/user-questions) |
| [`agent-team`](../packages/team/agent-team) | `team` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`subagent`](../packages/subagent/subagent), [`typert-protocol`](../packages/typert/protocol) |
| [`workflow-ptc`](../packages/workflow/workflow-ptc) | `workflow` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`ptc-runtime`](../packages/ptc-runtime/ptc-runtime), [`sandbox`](../packages/sandbox/sandbox), [`sandbox-policy`](../packages/sandbox/sandbox-policy), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`tools`](../packages/core/tools), [`workflow`](../packages/workflow/workflow), [`working-directory`](../packages/session/working-directory) |
| [`tool-subagent-control`](../packages/subagent/tool-subagent-control) | `subagent` | [`agent`](../packages/core/agent), [`agent-team`](../packages/team/agent-team), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`schedule`](../packages/schedule/schedule) | `schedule` | [`agent`](../packages/core/agent), [`api-session-controller`](../packages/api/session-controller), [`error`](../packages/util/error), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`session-persistence`](../packages/session/session-persistence), [`session-projection`](../packages/session/session-projection), [`storage-domain`](../packages/storage/storage-domain), [`subagent`](../packages/subagent/subagent), [`tools`](../packages/core/tools), [`typert-protocol`](../packages/typert/protocol), [`util-time`](../packages/util/time), [`workspace`](../packages/workspace/workspace) |
| [`sdk-client`](../packages/sdk/client) | `sdk` | [`error`](../packages/util/error), [`llm`](../packages/llm/llm), [`sdk-protocol`](../packages/sdk/protocol), [`session`](../packages/core/session) |
| [`tool-session-control`](../packages/session/tool-session-control) | `session` | [`api-session-controller`](../packages/api/session-controller), [`brand`](../packages/util/brand), [`error`](../packages/util/error), [`llm`](../packages/llm/llm), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`tools`](../packages/core/tools), [`workspace`](../packages/workspace/workspace) |
| [`tool-agent-team`](../packages/team/tool-agent-team) | `team` | [`agent`](../packages/core/agent), [`agent-team`](../packages/team/agent-team), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`client-test-runtime`](../packages/test-support/client-runtime) | `test-support` | [`api-gateway`](../packages/api/gateway), [`api-session-controller`](../packages/api/session-controller), [`api-workspace-controller`](../packages/api/workspace-controller), [`attachment`](../packages/attachment/attachment), [`client-connection`](../packages/client/connection), [`client-hmr`](../packages/client/hmr), [`client-modules`](../packages/client/modules), [`client-store`](../packages/client/store), [`client-ui-chat`](../packages/client/ui-chat), [`client-ui-context-menu`](../packages/client/ui-context-menu), [`client-ui-conversation`](../packages/client/ui-conversation), [`client-ui-renderer`](../packages/client/ui-renderer), [`client-ui-session`](../packages/client/ui-session), [`client-ui-session-status`](../packages/client/ui-session-status), [`client-ui-settings`](../packages/client/ui-settings), [`client-ui-slots`](../packages/client/ui-slots), [`client-web`](../packages/client/web), [`remote-mock`](../packages/test-support/remote-mock), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`typert-protocol`](../packages/typert/protocol) |
| [`subagent-dsh-sdk`](../packages/subagent/subagent-dsh-sdk) | `subagent` | [`agent`](../packages/core/agent), [`llm`](../packages/llm/llm), [`sdk-client`](../packages/sdk/client), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`subprocess`](../packages/subprocess/subprocess) |
| [`tool-schedule`](../packages/schedule/tool-schedule) | `schedule` | [`llm`](../packages/llm/llm), [`schedule`](../packages/schedule/schedule), [`subagent`](../packages/subagent/subagent), [`system-prompt`](../packages/core/system-prompt), [`tools`](../packages/core/tools) |
| [`sdk-jsonrpc-server`](../packages/sdk/server) | `sdk` | [`agent`](../packages/core/agent), [`agent-preset-registry`](../packages/preset/agent-preset-registry), [`attachment`](../packages/attachment/attachment), [`commands`](../packages/interaction/commands), [`deepseek-auth`](../packages/account/deepseek-auth), [`goal`](../packages/goal/goal), [`llm`](../packages/llm/llm), [`llm-deepseek-api-key`](../packages/llm/llm-deepseek-api-key), [`mcp-manager`](../packages/mcp/mcp-manager), [`permission-presets`](../packages/interaction/permission-presets), [`schedule`](../packages/schedule/schedule), [`scope`](../packages/core/scope), [`sdk-protocol`](../packages/sdk/protocol), [`session`](../packages/core/session), [`subagent`](../packages/subagent/subagent), [`user-approval`](../packages/interaction/user-approval), [`user-questions`](../packages/interaction/user-questions), [`util-time`](../packages/util/time), [`working-directory`](../packages/session/working-directory) |
<!-- END GENERATED module-graph:packages -->
