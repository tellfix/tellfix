<?php
/**
 * Deleting the plugin deletes its option.
 *
 * @package Tellfix
 */

namespace Tellfix\Tests;

use Brain\Monkey\Functions;

final class UninstallTest extends TestCase {

	/**
	 * @runInSeparateProcess
	 * @preserveGlobalState disabled
	 */
	public function test_deletes_the_option(): void {
		define( 'WP_UNINSTALL_PLUGIN', 'tellfix/tellfix.php' );
		Functions\when( 'is_multisite' )->justReturn( false );
		Functions\expect( 'delete_option' )->once()->with( 'tellfix_settings' );
		require dirname( __DIR__ ) . '/uninstall.php';
	}

	/**
	 * @runInSeparateProcess
	 * @preserveGlobalState disabled
	 */
	public function test_deletes_it_on_every_site_of_a_network(): void {
		define( 'WP_UNINSTALL_PLUGIN', 'tellfix/tellfix.php' );
		$switched = array();
		Functions\when( 'is_multisite' )->justReturn( true );
		Functions\when( 'get_sites' )->justReturn( array( 1, 2, 5 ) );
		Functions\when( 'switch_to_blog' )->alias(
			function ( $id ) use ( &$switched ) {
				$switched[] = $id;
			}
		);
		Functions\expect( 'restore_current_blog' )->times( 3 );
		Functions\expect( 'delete_option' )->times( 3 )->with( 'tellfix_settings' );
		require dirname( __DIR__ ) . '/uninstall.php';
		$this->assertSame( array( 1, 2, 5 ), $switched );
	}
}
