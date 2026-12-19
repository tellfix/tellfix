<?php
/**
 * The main file: what it hooks, and the version it states in three places.
 *
 * @package Tellfix
 */

namespace Tellfix\Tests;

use Brain\Monkey\Functions;

final class PluginTest extends TestCase {

	/**
	 * @runInSeparateProcess
	 * @preserveGlobalState disabled
	 */
	public function test_hooks_the_settings_page_only_in_the_admin(): void {
		Functions\when( 'is_admin' )->justReturn( true );
		Functions\when( 'plugin_basename' )->justReturn( 'tellfix/tellfix.php' );
		require dirname( __DIR__ ) . '/tellfix.php';
		$this->assertNotFalse( has_action( 'wp_footer', array( \Tellfix_Output::class, 'print_front_end' ) ) );
		$this->assertNotFalse( has_action( 'admin_menu', array( \Tellfix_Admin::class, 'add_page' ) ) );
		$this->assertNotFalse( has_filter( 'plugin_action_links_tellfix/tellfix.php', array( \Tellfix_Admin::class, 'action_links' ) ) );
	}

	/**
	 * @runInSeparateProcess
	 * @preserveGlobalState disabled
	 */
	public function test_on_the_site_hooks_only_the_output(): void {
		Functions\when( 'is_admin' )->justReturn( false );
		require dirname( __DIR__ ) . '/tellfix.php';
		$this->assertNotFalse( has_action( 'wp_footer', array( \Tellfix_Output::class, 'print_front_end' ) ) );
		$this->assertFalse( has_action( 'admin_menu', array( \Tellfix_Admin::class, 'add_page' ) ) );
	}

	public function test_states_one_version(): void {
		$main   = (string) file_get_contents( dirname( __DIR__ ) . '/tellfix.php' );
		$readme = (string) file_get_contents( dirname( __DIR__ ) . '/readme.txt' );
		$this->assertSame( 1, preg_match( '/^ \* Version:\s+(\S+)$/m', $main, $header ) );
		$this->assertSame( 1, preg_match( "/define\\( 'TELLFIX_VERSION', '([^']+)' \\)/", $main, $constant ) );
		$this->assertSame( 1, preg_match( '/^Stable tag: (\S+)$/m', $readme, $stable ) );
		$this->assertSame( $header[1], $constant[1] );
		$this->assertSame( $header[1], $stable[1] );
		$this->assertStringContainsString( '= ' . $header[1] . ' =', $readme, 'the changelog has an entry for it' );
	}

	public function test_the_readme_names_the_service_and_its_terms(): void {
		$readme = (string) file_get_contents( dirname( __DIR__ ) . '/readme.txt' );
		$this->assertStringContainsString( '= External services =', $readme );
		$this->assertStringContainsString( 'https://tellfix.app/legal/terms', $readme );
		$this->assertStringContainsString( 'https://tellfix.app/legal/privacy', $readme );
		$this->assertStringContainsString( \Tellfix_Settings::SCRIPT_URL, $readme );
		$this->assertStringContainsString( \Tellfix_Settings::ENDPOINT, $readme );
		$this->assertStringContainsString( 'page cache', strtolower( $readme ) );
	}
}
